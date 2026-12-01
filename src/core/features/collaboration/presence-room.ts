import type { AppBindings } from '../../app/types';
import type { FeatureContext } from '../../app/feature-context';
import { batchRequestReads } from '../../app/read-batches';
import { ApiProblem } from '../../app/problems';
import { createSessionService } from '../session/service';
import { requirePageLevel } from '../sharing/current-access';
import { can } from '../sharing/access';
import { personDisplayName, personInitials } from '../../shared/person-identity';
import type { Collaborator, PresencePosition } from './presence';
import { presencePage, presenceUpdate, sharedPresenceBlocks } from './service';

export interface PresenceAttachment extends PresencePosition {
    cookie: string;
    pageId: string;
    lastActiveAt: number;
}

export const presenceTag = 'page-presence';

export async function collaborationAccess(env: AppBindings, attachment: {cookie: string; pageId: string}, db = env.DB) {
    const session = createSessionService(db, {
        sessionSecret: env.SESSION_SECRET!,
        identityEnabled: env.SSO_ENABLED === 'true',
    });
    const actor = await session.authenticate(new Headers({cookie: attachment.cookie}));
    if (!actor)
        throw new ApiProblem(401, 'UNAUTHENTICATED', 'Session ended.');
    const ctx: FeatureContext = {db, files: env.FILES, jobs: env.JOBS, actor, now: new Date().toISOString()};
    const access = await requirePageLevel(ctx, attachment.pageId, 'view');
    return {ctx, access};
}

/** Socket attachments preserve ephemeral positions over hibernation. D1 remains the authority for access. */
export class PresenceRoom {
    private pending: Promise<void> = Promise.resolve();
    private scheduled?: Promise<void>;

    constructor(private state: DurableObjectState, private env: AppBindings) {}

    handles(socket: WebSocket) {
        return this.state.getTags(socket).includes(presenceTag);
    }

    async connect(cookie: string, pageId: string) {
        const attachment: PresenceAttachment = {
            cookie, pageId, lastActiveAt: Date.now(), cursor: null, viewport: null,
        };
        await collaborationAccess(this.env, attachment);
        const pair = new WebSocketPair();
        this.state.acceptWebSocket(pair[1], [presenceTag]);
        pair[1].serializeAttachment(attachment);
        this.state.waitUntil(this.publish());
        return new Response(null, {status: 101, webSocket: pair[0]});
    }

    async message(socket: WebSocket, message: string | ArrayBuffer) {
        const attachment = socket.deserializeAttachment() as PresenceAttachment;
        try {
            if (typeof message !== 'string' || message.length > 2048) throw new Error();
            const input = presenceUpdate.parse(JSON.parse(message));
            socket.serializeAttachment({
                ...attachment, cursor: input.cursor, viewport: input.viewport,
                lastActiveAt: input.active ? Date.now() : attachment.lastActiveAt,
            } satisfies PresenceAttachment);
        } catch {
            socket.close(1008, 'Invalid presence update');
        }
        await this.publish();
    }

    publish() {
        // Coalesce rapid updates before reading the latest positions and current access.
        if (this.scheduled) return this.scheduled;
        const current = this.pending.then(async () => {
            await new Promise(resolve => setTimeout(resolve, 25));
            this.scheduled = undefined;
            await this.broadcast();
        });
        this.scheduled = current;
        this.pending = current.catch(() => {});
        return current;
    }

    private async broadcast() {
        const sockets = this.state.getWebSockets(presenceTag).filter(socket => socket.readyState === WebSocket.OPEN);
        if (!sockets.length) return;
        const db = batchRequestReads(this.env.DB);
        const current = sockets.map(socket => ({socket, attachment: socket.deserializeAttachment() as PresenceAttachment}));
        const {pageId} = current[0].attachment;
        const [page, participants] = await Promise.all([presencePage(db, pageId), Promise.all(current.map(async ({socket, attachment}) => {
            try {
                const {ctx, access} = await collaborationAccess(this.env, attachment, db);
                return socket.readyState === WebSocket.OPEN
                    ? {socket, attachment, actor: ctx.actor, canEdit: can(access.decision, 'edit')} : null;
            } catch (cause) {
                if (!(cause instanceof ApiProblem)) throw cause;
                socket.close(1008, 'Access ended');
                return null;
            }
        }))]);
        const peers = participants.filter(peer => peer !== null);
        if (!peers.length) return;
        if (!page) {
            for (const peer of peers) peer.socket.close(1008, 'Access ended');
            return;
        }
        const roster = new Map<string, Collaborator>();
        for (const {actor, canEdit, attachment} of peers) {
            if ((roster.get(actor.id)?.lastActiveAt ?? 0) > attachment.lastActiveAt) continue;
            const editing = canEdit && !page.readOnly && attachment.cursor !== null;
            roster.set(actor.id, {
                id: actor.id,
                displayName: personDisplayName(actor.displayName, actor.email),
                initials: personInitials(actor.displayName, actor.email),
                editing,
                cursor: editing ? attachment.cursor : null,
                viewport: attachment.viewport,
                lastActiveAt: attachment.lastActiveAt,
            });
        }
        const collaborators = [...roster.values()];
        const workingReaders = new Set(peers.filter(peer => peer.canEdit).map(peer => peer.actor.id));
        const shared = page.published && page.published !== page.working && peers.some(peer => !peer.canEdit)
            ? await sharedPresenceBlocks(db, pageId, page.working, page.published, collaborators)
            : null;
        const forAudience = (canReadWorking: boolean) => shared
            ? collaborators.map(person => canReadWorking === workingReaders.has(person.id) ? person : {
                ...person,
                cursor: person.cursor && shared.has(person.cursor.blockId) ? person.cursor : null,
                viewport: person.viewport?.blockId && shared.has(person.viewport.blockId) ? person.viewport : null,
            })
            : collaborators;
        const observedAt = Date.now();
        const frame = (canReadWorking: boolean) =>
            JSON.stringify({type: 'presence', collaborators: forAudience(canReadWorking), observedAt});
        const workingFrame = frame(true);
        const publishedFrame = shared ? frame(false) : workingFrame;
        for (const {socket, canEdit} of peers) {
            if (socket.readyState !== WebSocket.OPEN) continue;
            socket.send(canEdit ? workingFrame : publishedFrame);
        }
    }
}
