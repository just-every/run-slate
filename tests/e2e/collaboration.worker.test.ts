import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { createApi } from '../../src/core/app/hono';
import { seedContainer, seedContainerGrant, seedMember, seedWorkspace, sessionFor } from './setup/fixtures';
import { resetDeployment } from './setup/reset-deployment';

beforeEach(resetDeployment);

it('COLLAB-001 — core wiki sockets merge interleaved paragraph edits into one durable revision history', async () => {
    const { workspaceId } = await seedWorkspace();
    const alice = await seedMember(workspaceId, { role: 'owner', displayName: 'Alice', email: 'alice@example.test' });
    const bob = await seedMember(workspaceId, { role: 'member', displayName: 'Bob', email: 'bob@example.test' });
    const [aliceCookie, bobCookie] = await Promise.all([sessionFor(alice.memberId), sessionFor(bob.memberId)]);
    const { containerId } = await seedContainer(workspaceId, { ownerMemberId: alice.memberId, visibility: 'private' });
    await seedContainerGrant(containerId, { principalKind: 'member', principalId: alice.memberId, level: 'full' });
    const origin = new URL(String(env.APP_URL)).origin;
    const bindings = { ...env, SLATE_PROFILE: 'core-wiki' };
    const api = createApi();
    const request = (cookie: string, path: string, body?: unknown, method = body ? 'POST' : 'GET') => api.request(origin + path, {
        method,
        headers: { cookie, origin, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    }, bindings);
    const ok = async (path: string, input?: unknown) => {
        const result = await request(aliceCookie, path, input);
        expect(result.status, await result.clone().text()).toBe(200);
        return result.json<any>();
    };
    const blockId = crypto.randomUUID();
    const styled = { text: 'handover', marks: ['bold'] };
    const pageId = (await ok('/api/pages', {
        operationKey: crypto.randomUUID(), containerId, title: 'Live editing',
        blocks: [{ id: blockId, blockType: 'paragraph', treePosition: 'a', content: { text: [styled] } }],
    })).value.pageId;
    await ok('/api/sharing', {
        operationKey: crypto.randomUUID(), targetKind: 'page', targetId: pageId,
        principalKind: 'member', principalId: bob.memberId, level: 'edit',
    });
    const base = (await ok(`/api/pages/${pageId}`)).blocks[0].revisionId;
    const path = `/api/collaboration/${pageId}/socket?mode=edit`;
    const sockets: WebSocket[] = [];
    async function connect(cookie: string) {
        const response = await api.request(origin + path, { headers: { cookie, origin, Upgrade: 'websocket' } }, bindings);
        expect(response.status).toBe(101);
        const socket = response.webSocket!;
        socket.accept();
        sockets.push(socket);
        return socket;
    }
    const input = (text: {text: string; marks?: string[]}[]) => ({
        type: 'edit', blockId, operationKey: crypto.randomUUID(),
        expectedRevisionId: base, mergeText: true, content: { text },
    });
    const foreign = await seedWorkspace({ name: 'Another installation' });
    const { memberId: foreignOwner } = await seedMember(foreign.workspaceId, { role: 'owner', displayName: 'Foreign owner', email: 'foreign@example.test' });
    const foreignCookie = await sessionFor(foreignOwner);
    const foreignSocket = await api.request(origin + path, { headers: { cookie: foreignCookie, origin, Upgrade: 'websocket' } }, bindings);
    expect(foreignSocket.status).toBe(401);
    const { type: _type, blockId: _blockId, mergeText, ...foreignEdit } = input([{ text: 'Wrong workspace' }]);
    const blockPath = `/api/pages/${pageId}/blocks/${blockId}`;
    expect((await request(foreignCookie, blockPath, { ...foreignEdit, mergeText }, 'PATCH')).status).toBe(401);
    expect((await request(foreignCookie, `${blockPath}/restore`, foreignEdit)).status).toBe(401);
    function send(socket: WebSocket, edit: ReturnType<typeof input>) {
        return new Promise<any>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Collaboration acknowledgement timed out')), 5000);
            socket.addEventListener('message', function receive(event) {
                const message = JSON.parse(String(event.data));
                if (message.type === 'changed') return;
                clearTimeout(timer);
                socket.removeEventListener('message', receive);
                resolve(message);
            });
            socket.send(JSON.stringify(edit));
        });
    }
    try {
        const [a, b] = await Promise.all([connect(aliceCookie), connect(bobCookie)]);
        const editA = input([{ text: 'Start ' }, styled]), editB = input([{ text: 'handover complete' }]);
        const [first, second] = await Promise.all([send(a, editA), send(b, editB)]);
        expect(first).toMatchObject({ type: 'committed', receipt: { operationKey: editA.operationKey } });
        expect(second).toMatchObject({ type: 'committed', receipt: { operationKey: editB.operationKey } });
        b.close();
        expect(await send(await connect(bobCookie), editB)).toEqual(second);
        const document = await ok(`/api/pages/${pageId}`);
        expect(document.blocks[0].content.text).toEqual([{ text: 'Start handover complete' }]);
        const history = await ok(`/api/revisions/${pageId}`);
        expect(history.items).toHaveLength(3);
        expect(history.items.map((item: {id: string}) => item.id)).toEqual(expect.arrayContaining([first.value.revisionId, second.value.revisionId]));
        for (const revision of [first, second]) {
            const saved = await ok(`/api/revisions/${pageId}/${revision.value.revisionId}`);
            expect(saved.blocks[0].content.text).toEqual(revision.value.text);
        }
    } finally {
        for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.close();
    }
});
