import { readLaunchProfile } from "../../platform/config/launch-profile";
import type { AppBindings } from '../../app/types';
import type { FeatureContext } from '../../app/feature-context';
import { ApiProblem } from '../../app/problems';
import { collaborationAccess, PresenceRoom } from './presence-room';
interface Attachment {
    cookie: string;
    pageId: string;
    sessionId: string;
    lastRevision: string | null;
}
/** One room per page. Durable D1 commits remain authoritative; sockets carry proposals and committed snapshots. */
export class ContentCollaboration {
    private accessTimer: ReturnType<typeof setInterval> | undefined;
    private checking = false;
    private presence: PresenceRoom;
    private legacySockets() {
        return this.state.getWebSockets().filter(socket => !this.presence.handles(socket));
    }
    private startAccessChecks() { if (this.accessTimer)
        return; this.accessTimer = setInterval(() => { if (this.checking)
        return; const sockets = this.legacySockets().filter(s => s.readyState === WebSocket.OPEN); if (!sockets.length) {
        clearInterval(this.accessTimer);
        this.accessTimer = undefined;
        return;
    } this.checking = true; this.state.waitUntil(Promise.all(sockets.map(async (socket) => { try {
        await this.context(socket.deserializeAttachment() as Attachment);
    }
    catch {
        socket.close(1008, 'Access ended');
        await this.removePresence(socket);
    } })).finally(() => { this.checking = false; })); }, 1000); }
    constructor(private state: DurableObjectState, private env: AppBindings) {
        this.presence = new PresenceRoom(state, env);
    }
    private async context(a: Attachment): Promise<FeatureContext> {
        if (readLaunchProfile(this.env.SLATE_PROFILE) !== 'flagship')
            throw new ApiProblem(403, 'FEATURE_DISABLED', 'Live co-editing is unavailable in the core-wiki profile.');
        return (await collaborationAccess(this.env, a)).ctx;
    }
    async fetch(request: Request) {
        if (request.method === 'POST' && new URL(request.url).pathname === '/invalidate') {
            await this.presence.publish();
            for (const socket of this.legacySockets())
                await this.sendSnapshot(socket);
            return new Response(null, { status: 204 });
        }
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
            return new Response('WebSocket upgrade required', { status: 426 });
        const u = new URL(request.url);
        if (request.headers.get('origin') && request.headers.get('origin') !== u.origin)
            return new Response('Cross-origin collaboration denied', { status: 403 });
        const a: Attachment = { cookie: request.headers.get('cookie') ?? '', pageId: u.searchParams.get('pageId') ?? '', sessionId: crypto.randomUUID(), lastRevision: null };
        try {
            if (u.pathname.endsWith('/presence/socket')) {
                const response = await this.presence.connect(a.cookie, a.pageId);
                if (await this.state.storage.getAlarm() === null)
                    await this.state.storage.setAlarm(Date.now() + 2000);
                return response;
            }
            const ctx = await this.context(a);
            const pair = new WebSocketPair();
            this.state.acceptWebSocket(pair[1]);
            this.startAccessChecks();
            pair[1].serializeAttachment(a);
            const {updatePresence}=await import('./service');
            await updatePresence(ctx, a.pageId, a.sessionId, null);
            await this.sendSnapshot(pair[1]);
            await this.state.storage.setAlarm(Date.now() + 2000);
            return new Response(null, { status: 101, webSocket: pair[0] });
        }
        catch (e) {
            return new Response(e instanceof Error ? e.message : 'Access denied', { status: e instanceof ApiProblem ? e.status : 500 });
        }
    }
    private async sendSnapshot(socket: WebSocket) {
        const a = socket.deserializeAttachment() as Attachment;
        try {
            const ctx = await this.context(a);
            const {collaborationSnapshot,refreshPresence}=await import('./service');
            await refreshPresence(ctx, a.pageId, a.sessionId);
            const data = await collaborationSnapshot(ctx, a.pageId);
            socket.send(JSON.stringify({ type: 'snapshot', ...data }));
            a.lastRevision = data.document.workingRevisionId;
            socket.serializeAttachment(a);
        }
        catch {
            socket.close(1008, 'Access ended');
            await this.removePresence(socket);
        }
    }
    async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
        if (this.presence.handles(socket)) return this.presence.message(socket, message);
        const a = socket.deserializeAttachment() as Attachment;
        try {
            if (typeof message !== 'string' || message.length > 1048576)
                throw new ApiProblem(400, 'INVALID_MESSAGE', 'Invalid collaboration message.');
            const input = JSON.parse(message), ctx = await this.context(a);
            if (input.type === 'edit') {
                const {updateBlock}=await import('../editor/service');
                const result = await updateBlock(ctx, a.pageId, input.blockId, { operationKey: input.operationKey, expectedRevisionId: input.expectedRevisionId, content: input.content });
                socket.send(JSON.stringify({ type: 'committed', ...result }));
                for (const peer of this.legacySockets())
                    await this.sendSnapshot(peer);
            }
            else if (input.type === 'presence') {
                const {updatePresence}=await import('./service');
                await updatePresence(ctx, a.pageId, a.sessionId, input.cursor);
                for (const peer of this.legacySockets())
                    await this.sendSnapshot(peer);
            }
            else if (input.type === 'refresh')
                await this.sendSnapshot(socket);
            else
                throw new ApiProblem(400, 'UNKNOWN_MESSAGE', 'Unknown collaboration message.');
        }
        catch (e) {
            socket.send(JSON.stringify({ type: 'error', code: e instanceof ApiProblem ? e.code : 'COLLABORATION_FAILED', message: e instanceof Error ? e.message : 'Collaboration failed', details: e instanceof ApiProblem ? e.details : undefined }));
        }
    }
    async alarm() {
        await this.presence.publish();
        const legacy = this.legacySockets();
        if (legacy.length) this.startAccessChecks();
        for (const socket of legacy)
            await this.sendSnapshot(socket);
        if (this.state.getWebSockets().length)
            await this.state.storage.setAlarm(Date.now() + 2000);
    }
    private async removePresence(socket: WebSocket) {
        const a = socket.deserializeAttachment() as Attachment;
        await this.env.DB.prepare('DELETE FROM content_presence WHERE page_id=? AND session_id=?').bind(a.pageId, a.sessionId).run();
    }
    async webSocketClose(socket: WebSocket, code = 1000, reason = '') {
        // Hibernating sockets require an explicit close response to finish the peer handshake.
        socket.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason);
        if (this.presence.handles(socket)) await this.presence.publish();
        else await this.removePresence(socket);
    }
    async webSocketError(socket: WebSocket) {
        socket.close(1011, 'Collaboration connection failed');
        if (this.presence.handles(socket)) await this.presence.publish();
        else await this.removePresence(socket);
    }
}
