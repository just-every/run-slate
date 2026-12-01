import type { AppBindings } from '../../app/types';
import type { FeatureContext } from '../../app/feature-context';
import { ApiProblem } from '../../app/problems';
import { PresenceRoom } from './presence-room';
interface Attachment {
    cookie: string;
    pageId: string;
    sessionId: string;
    editor?: boolean;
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
        const [{createSessionService},{requirePageLevel},{actorFence,guard}] = await Promise.all([import('../session/service'),import('../sharing/current-access'),import('../session/native/store')]);
        const identityEnabled = this.env.SSO_ENABLED === 'true';
        const current = await createSessionService(this.env.DB, { sessionSecret: this.env.SESSION_SECRET!, identityEnabled }).current(new Request('https://slate.invalid/', { headers: { cookie: a.cookie } }));
        if (!current)
            throw new ApiProblem(401, 'UNAUTHENTICATED', 'Session ended.');
        const ctx = { db: this.env.DB, files: this.env.FILES, jobs: this.env.JOBS, actor: current.member, now: new Date().toISOString(),
            credentialGuard: () => guard(this.env.DB, actorFence(current.session, Date.now(), identityEnabled)) };
        await requirePageLevel(ctx, a.pageId, a.editor ? 'edit' : 'view');
        return ctx;
    }
    async fetch(request: Request) {
        if (request.method === 'POST' && new URL(request.url).pathname === '/invalidate') {
            await this.broadcast();
            return new Response(null, { status: 204 });
        }
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
            return new Response('WebSocket upgrade required', { status: 426 });
        const u = new URL(request.url);
        if (request.headers.get('origin') && request.headers.get('origin') !== u.origin)
            return new Response('Cross-origin collaboration denied', { status: 403 });
        const a: Attachment = { cookie: request.headers.get('cookie') ?? '', pageId: u.searchParams.get('pageId') ?? '', sessionId: crypto.randomUUID(), editor: u.searchParams.get('mode') === 'edit' };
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
            if (!a.editor) await this.sendSnapshot(pair[1]);
            await this.state.storage.setAlarm(Date.now() + 2000);
            return new Response(null, { status: 101, webSocket: pair[0] });
        }
        catch (e) {
            return new Response(e instanceof Error ? e.message : 'Access denied', { status: e instanceof ApiProblem ? e.status : 500 });
        }
    }
    private async broadcast() {
        await Promise.all([this.presence.publish(), ...this.legacySockets().map(socket => this.sendSnapshot(socket))]);
    }
    private async sendSnapshot(socket: WebSocket, notifyEditor = true) {
        if (socket.readyState !== WebSocket.OPEN) return;
        const a = socket.deserializeAttachment() as Attachment;
        try {
            const ctx = await this.context(a);
            const {collaborationSnapshot,refreshPresence}=await import('./service');
            await refreshPresence(ctx, a.pageId, a.sessionId);
            if (a.editor) {
                if (notifyEditor) socket.send(JSON.stringify({ type: 'changed' }));
                return;
            }
            const data = await collaborationSnapshot(ctx, a.pageId);
            socket.send(JSON.stringify({ type: 'snapshot', ...data }));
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
            let input;
            try { input = JSON.parse(message); }
            catch { throw new ApiProblem(400, 'INVALID_MESSAGE', 'Invalid collaboration message.'); }
            if (!input || typeof input !== 'object') throw new ApiProblem(400, 'INVALID_MESSAGE', 'Invalid collaboration message.');
            const ctx = await this.context(a).catch(async error => {
                socket.close(1008, 'Access ended');
                await this.removePresence(socket);
                throw error;
            });
            if (input.type === 'edit') {
                const {updateBlock}=await import('../editor/service');
                const {collaborationBlockSchema} = await import('../pages/input');
                const { type: _type, blockId, ...proposal } = input;
                const edit = collaborationBlockSchema.safeParse(proposal);
                if (!edit.success || typeof blockId !== 'string' || !blockId || blockId.length > 160)
                    throw new ApiProblem(400, 'INVALID_MESSAGE', 'Invalid collaboration edit.');
                const result = await updateBlock(ctx, a.pageId, blockId, edit.data);
                socket.send(JSON.stringify({ type: 'committed', ...result }));
                await this.broadcast();
            }
            else if (input.type === 'presence') {
                const {updatePresence}=await import('./service');
                await updatePresence(ctx, a.pageId, a.sessionId, input.cursor);
                await this.broadcast();
            }
            else if (input.type === 'refresh')
                await this.sendSnapshot(socket);
            else
                throw new ApiProblem(400, 'UNKNOWN_MESSAGE', 'Unknown collaboration message.');
        }
        catch (e) {
            if (socket.readyState === WebSocket.OPEN)
                socket.send(JSON.stringify({ type: 'error', code: e instanceof ApiProblem ? e.code : 'COLLABORATION_FAILED', message: e instanceof ApiProblem ? e.message : 'Collaboration failed', details: e instanceof ApiProblem ? e.details : undefined }));
        }
    }
    async alarm() {
        const sockets = this.legacySockets();
        if (sockets.length) this.startAccessChecks();
        await Promise.all([this.presence.publish(), ...sockets.map(socket => this.sendSnapshot(socket, false))]);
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
