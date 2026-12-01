import { createHash } from 'node:crypto';
import { env } from 'cloudflare:test';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, expect, it } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';
import { resetDeployment } from '../setup/reset-deployment';

beforeEach(resetDeployment);

const key = () => crypto.randomUUID();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function httpFor(ownerCookie: string) {
    const app = createApi(), origin = String(env.APP_URL);
    function request(path: string, method = 'GET', body?: unknown, cookie = ownerCookie) {
        return app.request(origin + path, {
            method,
            headers: { cookie, origin, ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
            body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
        }, env);
    }
    async function ok(path: string, method = 'GET', body?: unknown, cookie?: string) {
        const response = await request(path, method, body, cookie);
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json<any>();
    }
    return { request, ok };
}

async function policyPdf(width: number) {
    const document = await PDFDocument.create();
    document.addPage([width, 400]);
    return document.save();
}

it('BLOCK-022 — retains same-name uploads and restores through the native attachment door', async () => {
    const { workspaceId } = await seedWorkspace();
    const owner = (await seedMember(workspaceId, { role: 'owner', email: 'owner@attachments.test', displayName: 'Policy owner' })).memberId;
    const editor = (await seedMember(workspaceId, { role: 'member', email: 'editor@attachments.test', displayName: 'Policy editor' })).memberId;
    const reader = (await seedMember(workspaceId, { role: 'member', email: 'reader@attachments.test', displayName: 'Policy reader' })).memberId;
    const outsider = (await seedMember(workspaceId, { role: 'member', email: 'outsider@attachments.test', displayName: 'Uninvited member' })).memberId;
    const [ownerCookie, editorCookie, readerCookie, outsiderCookie] = await Promise.all([owner, editor, reader, outsider].map(id => sessionFor(id)));
    const { request, ok } = httpFor(ownerCookie!);
    const containerId = (await ok('/api/containers', 'POST', { operationKey: key(), name: 'Private policies', visibility: 'private' })).value.id;
    const createPage = async (title: string) => (await ok('/api/pages', 'POST', { operationKey: key(), title, containerId })).value.pageId;
    const pageId = await createPage('Policy binder');
    for (const [principalId, level] of [[editor, 'edit'], [reader, 'view']]) {
        await ok('/api/sharing', 'POST', { operationKey: key(), targetKind: 'page', targetId: pageId, principalKind: 'member', principalId, level });
    }
    const page = `/api/pages/${pageId}`;
    const first = await policyPdf(500), second = await policyPdf(600);
    expect(hash(first)).not.toEqual(hash(second));
    function fileForm(bytes: Uint8Array, name = 'policy.pdf', targetPage = pageId) {
        const form = new FormData();
        form.set('operationKey', key());
        form.set('pageId', targetPage);
        form.set('file', new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
        return form;
    }
    const v1 = (await ok('/api/media', 'POST', fileForm(first))).value;
    await ok(page + '/blocks', 'PUT', {
        operationKey: key(), expectedRevisionId: (await ok(page)).page.revisionId,
        blocks: [{ id: key(), blockType: 'media', treePosition: '0', content: { kind: 'file',
            source: { fileId: v1.id, url: v1.url, name: v1.name }, caption: '', alt: '' } }],
    });
    const before = await ok(page);
    expect(before.blocks[0].attachment.version).toBe(1);
    const secondForm = fileForm(second);
    secondForm.set('note', 'Revised policy');
    const upload = await ok('/api/media', 'POST', secondForm, editorCookie);
    const v2 = upload.value;
    expect(v1).toMatchObject({ version: 1, sha256: hash(first) });
    expect(v2).toMatchObject({ id: v1.id, url: v1.url, version: 2, sha256: hash(second) });
    expect(await ok('/api/media', 'POST', secondForm, editorCookie)).toEqual(upload);
    const current = await ok(page, 'GET', undefined, readerCookie);
    expect(current.blocks).toHaveLength(1);
    expect(current.blocks[0]).toMatchObject({ content: { source: { fileId: v1.id } }, attachment: { version: 2 } });

    const histories = v1.url + '/versions';
    async function download(url: string, bytes: Uint8Array, cookie?: string) {
        const response = await request(url, 'GET', undefined, cookie);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
    const history = await ok(histories, 'GET', undefined, readerCookie);
    expect(history.items).toMatchObject([
        { version: 2, sizeBytes: second.byteLength, sha256: hash(second), uploaderMemberId: editor, uploaderDisplayName: 'Policy editor',
            note: 'Revised policy', createdAt: upload.receipt.committedAt },
        { version: 1, sizeBytes: first.byteLength, sha256: hash(first), uploaderMemberId: owner, note: null },
    ]);
    await download(v1.downloadUrl, first, readerCookie);
    await download(v2.downloadUrl, second, readerCookie);
    await download(v1.url, second, readerCookie);

    const restorePath = histories + '/1/restore', restore = { operationKey: key() };
    expect((await request(restorePath, 'POST', restore, readerCookie)).status).toBe(404);
    const restored = await ok(restorePath, 'POST', restore, editorCookie);
    expect(restored.value).toMatchObject({ id: v1.id, version: 3, sha256: hash(first) });
    expect(await ok(restorePath, 'POST', restore, editorCookie)).toEqual(restored);
    expect((await ok(histories)).items.map((item: { version: number }) => item.version)).toEqual([3, 2, 1]);
    await download(restored.value.downloadUrl, first);
    await download(v1.url, first);
    await download(v2.downloadUrl, second);

    const prior = await ok(`/api/revisions/${pageId}/${before.workingRevisionId}`, 'GET', undefined, readerCookie);
    expect(prior.blocks[0].attachment).toMatchObject({ version: 1, historical: true });
    await download(prior.blocks[0].attachment.url, first, readerCookie);
    for (const url of [v1.url, v1.downloadUrl, v2.downloadUrl, restored.value.downloadUrl, prior.blocks[0].attachment.url, histories])
        expect((await request(url, 'GET', undefined, outsiderCookie)).status).toBe(404);

    const otherPage = await createPage('Separate policies');
    const other = (await ok('/api/media', 'POST', fileForm(first, 'policy.pdf', otherPage))).value;
    expect(other.id).not.toBe(v1.id);
    const replace = fileForm(second, 'renamed.pdf');
    replace.set('attachmentId', other.id);
    expect((await request('/api/media', 'POST', replace)).status).toBe(404);
    replace.set('attachmentId', v1.id);
    expect((await ok('/api/media', 'POST', replace)).value).toMatchObject({ id: v1.id, version: 4, name: 'renamed.pdf' });
    await download(v1.downloadUrl, first);

    const concurrentPage = await createPage('Concurrent uploads');
    const simultaneous = await Promise.all([first, second].map(bytes => ok('/api/media', 'POST', fileForm(bytes, 'policy.pdf', concurrentPage))));
    expect(simultaneous.map(result => result.value.version).sort()).toEqual([1, 2]);
    expect(simultaneous[0].value.id).toBe(simultaneous[1].value.id);
    for (const [index, result] of simultaneous.entries()) await download(result.value.downloadUrl, [first, second][index]!);
    const concurrentObjects = await env.FILES.list({ prefix: `pages/${workspaceId}/${concurrentPage}/` });
    expect(concurrentObjects.objects).toHaveLength(2);

    const archive = `/api/archive/${pageId}`;
    await ok(archive, 'POST', { operationKey: key(), action: 'trash', expectedRevisionId: (await ok(page)).page.revisionId });
    await ok(archive + '/permanent-delete', 'POST', { operationKey: key(), confirmedPageIds: [pageId] },
        await sessionFor(owner, { freshProof: true }));
    expect((await env.FILES.list({ prefix: `pages/${workspaceId}/${pageId}/` })).objects).toHaveLength(0);
    expect((await env.FILES.list({ prefix: `pages/${workspaceId}/${concurrentPage}/` })).objects).toHaveLength(2);
    const retained = await env.DB.prepare('SELECT attachment_version, original_name, content_sha256, uploaded_by_member_id, version_note FROM files WHERE page_id=? ORDER BY attachment_version')
        .bind(pageId).all();
    expect(retained.results).toEqual([1, 2, 3, 4].map(version => ({
        attachment_version: version, original_name: 'Deleted file', content_sha256: null, uploaded_by_member_id: null, version_note: null,
    })));
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM operation_receipts WHERE target_kind='file' AND target_id=?").bind(v1.id).first('n')).toBe(0);

});

it('BLOCK-022 — keeps discarded and unpublished attachment bytes out of published history', async () => {
    const { workspaceId } = await seedWorkspace();
    const owner = (await seedMember(workspaceId, { role: 'owner', email: 'owner@publication.test', displayName: 'Publication owner' })).memberId;
    const reader = (await seedMember(workspaceId, { role: 'member', email: 'reader@publication.test', displayName: 'Publication reader' })).memberId;
    const [ownerCookie, readerCookie] = await Promise.all([sessionFor(owner), sessionFor(reader)]);
    await env.DB.prepare('INSERT INTO workspace_policies (workspace_id,profile_json,updated_at) VALUES (?,?,?)')
        .bind(workspaceId, JSON.stringify({ 'page.lifecycle.v1': 'draft-then-publish' }), new Date().toISOString()).run();
    const { request, ok } = httpFor(ownerCookie);
    const containerId = (await ok('/api/containers', 'POST', { operationKey: key(), name: 'Editorial', visibility: 'private' })).value.id;
    const created = (await ok('/api/pages', 'POST', { operationKey: key(), containerId, title: 'Policy' })).value;
    const pageId = created.pageId, page = `/api/pages/${pageId}`;
    async function upload(text: string) {
        const form = new FormData();
        form.set('operationKey', key());
        form.set('pageId', pageId);
        form.set('file', new File([text], 'policy.txt', { type: 'text/plain' }));
        return (await ok('/api/media', 'POST', form)).value;
    }
    const v1 = await upload('published original');
    await ok(page + '/blocks', 'PUT', {
        operationKey: key(), expectedRevisionId: created.revisionId,
        blocks: [{ id: key(), blockType: 'media', treePosition: '0', content: { kind: 'file',
            source: { fileId: v1.id, url: v1.url, name: v1.name }, caption: '', alt: '' } }],
    });
    const publish = async () => (await ok(page + '/publish', 'POST', {
        operationKey: key(), expectedRevisionId: (await ok(page)).page.revisionId,
    })).value.revisionId;
    const firstPublished = await publish();
    await ok('/api/sharing', 'POST', { operationKey: key(), targetKind: 'page', targetId: pageId, principalKind: 'member', principalId: reader, level: 'view' });
    const v2 = await upload('never published');
    expect(v2).toMatchObject({ id: v1.id, version: 2 });
    expect(await (await request(v1.url, 'GET', undefined, readerCookie)).text()).toBe('published original');
    expect((await request(v2.downloadUrl, 'GET', undefined, readerCookie)).status).toBe(404);
    await ok(page + '/discard-changes', 'POST', { operationKey: key(), expectedRevisionId: (await ok(page)).page.revisionId });
    expect(await (await request(v1.url)).text()).toBe('published original');
    await ok(page, 'PATCH', { operationKey: key(), expectedRevisionId: (await ok(page)).page.revisionId, properties: { title: 'Policy handbook' } });
    await publish();
    expect((await ok(page, 'GET', undefined, readerCookie)).blocks[0].attachment.version).toBe(1);

    const v3 = await upload('published replacement');
    expect(v3).toMatchObject({ id: v1.id, version: 3 });
    const thirdPublished = await publish();
    const history = await ok(v1.url + '/versions', 'GET', undefined, readerCookie);
    expect(history.currentVersion).toBe(3);
    expect(history.items.map((item: { version: number }) => item.version)).toEqual([3, 1]);
    expect(await (await request(v1.downloadUrl, 'GET', undefined, readerCookie)).text()).toBe('published original');
    expect(await (await request(v3.downloadUrl, 'GET', undefined, readerCookie)).text()).toBe('published replacement');
    for (const url of [v2.downloadUrl, `${v2.downloadUrl}&revision=${thirdPublished}`])
        expect((await request(url, 'GET', undefined, readerCookie)).status).toBe(404);
    const firstRevision = await ok(`/api/revisions/${pageId}/${firstPublished}`, 'GET', undefined, readerCookie);
    expect(await (await request(firstRevision.blocks[0].attachment.url, 'GET', undefined, readerCookie)).text()).toBe('published original');
});

it('BLOCK-022 — restores workspace attachment bytes, metadata and revision pins', async () => {
    const email = 'owner@version-backup.test';
    async function setupOwner() {
        const { workspaceId } = await seedWorkspace();
        return (await seedMember(workspaceId, { role: 'owner', email, displayName: 'Backup owner', isSetupOwner: true })).memberId;
    }
    const owner = await setupOwner();
    const source = httpFor(await sessionFor(owner, { freshProof: true }));
    const containerId = (await source.ok('/api/containers', 'POST', { operationKey: key(), name: 'Backup', visibility: 'private' })).value.id;
    const { pageId, revisionId } = (await source.ok('/api/pages', 'POST', { operationKey: key(), containerId, title: 'Policy' })).value;
    const page = `/api/pages/${pageId}`;
    async function upload(bytes: Uint8Array, note: string) {
        const form = new FormData();
        form.set('operationKey', key());
        form.set('pageId', pageId);
        form.set('note', note);
        form.set('file', new File([new Uint8Array(bytes)], 'policy.pdf', { type: 'application/pdf' }));
        return (await source.ok('/api/media', 'POST', form)).value;
    }
    const first = await policyPdf(100), second = await policyPdf(200);
    const v1 = await upload(first, 'Original policy');
    const earlier = (await source.ok(page + '/blocks', 'PUT', {
        operationKey: key(), expectedRevisionId: revisionId,
        blocks: [{ id: key(), blockType: 'media', treePosition: '0', content: { kind: 'file',
            source: { fileId: v1.id, url: v1.url, name: v1.name }, caption: '', alt: '' } }],
    })).value.revisionId;
    await upload(second, 'Updated policy');
    const historyPath = v1.url + '/versions';
    await source.ok(historyPath + '/1/restore', 'POST', { operationKey: key(), note: 'Restore original' });
    const history = await source.ok(historyPath);
    expect(history.items.map((item: { version: number }) => item.version)).toEqual([3, 2, 1]);
    const exported = await source.ok('/api/exports/workspace', 'POST', { operationKey: key() });
    expect(exported.state).toBe('completed');
    const archive = await source.request(`/api/exports/${exported.id}/download`);
    expect(archive.status).toBe(200);
    const archiveBytes = await archive.arrayBuffer();

    await resetDeployment();
    const target = httpFor(await sessionFor(await setupOwner(), { freshProof: true }));
    const form = new FormData();
    form.set('file', new File([archiveBytes], 'workspace.zip', { type: 'application/zip' }));
    expect((await target.ok('/api/exports/restore', 'POST', form)).state).toBe('completed');
    const restored = httpFor(await sessionFor(owner));
    expect(await restored.ok(historyPath)).toEqual(history);
    expect((await restored.ok(page)).blocks[0].attachment.version).toBe(3);
    const revision = await restored.ok(`/api/revisions/${pageId}/${earlier}`);
    expect(revision.blocks[0].attachment.version).toBe(1);
    for (const [url, expected] of [
        [history.items[0].downloadUrl, first],
        [history.items[1].downloadUrl, second],
        [history.items[2].downloadUrl, first],
        [revision.blocks[0].attachment.url, first],
    ] as const) {
        const response = await restored.request(url);
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected);
    }
});

it('BLOCK-022 — readable exports re-import the selected and pinned bytes and report history omissions', async () => {
    const { workspaceId } = await seedWorkspace();
    const { memberId } = await seedMember(workspaceId, {
        role: 'owner', email: 'owner@readable.test', displayName: 'Readable owner',
    });
    const { request, ok } = httpFor(await sessionFor(memberId));
    const containerId = (await ok('/api/containers', 'POST', { operationKey: key(), name: 'Readable' })).value.id;
    const { pageId } = (await ok('/api/pages', 'POST', { operationKey: key(), containerId, title: 'Byte selections' })).value;
    const page = `/api/pages/${pageId}`;
    async function upload(text: string, contentType: string, filename: string, attachmentId?: string) {
        const form = new FormData();
        form.set('operationKey', key());
        form.set('pageId', pageId);
        form.set('file', new File([text], filename, { type: contentType }));
        if (attachmentId) form.set('attachmentId', attachmentId);
        return (await ok('/api/media', 'POST', form)).value;
    }
    const first = await upload('original bytes', 'text/plain', 'policy.txt');
    const second = await upload('policy,updated', 'text/csv', 'updated.csv', first.id);
    expect(second.id).toBe(first.id);
    await ok(page + '/blocks', 'PUT', {
        operationKey: key(), expectedRevisionId: (await ok(page)).page.revisionId,
        blocks: [first.downloadUrl, second.url].map((url, index) => ({
            id: key(), blockType: 'media', treePosition: String(index), content: {
                kind: 'file', source: { fileId: first.id, url, name: first.name }, caption: '', alt: '',
            },
        })),
    });
    const exported = await request('/api/exports/readable', 'POST', { scope: 'page', id: pageId, format: 'html' });
    expect(exported.status).toBe(200);
    const form = new FormData();
    form.set('operationKey', key());
    form.set('format', 'slate-readable');
    form.set('file', new File([await exported.arrayBuffer()], 'readable.zip', { type: 'application/zip' }));
    const job = await ok('/api/imports', 'POST', form);
    const imported = await ok(`/api/imports/${job.id}/run`, 'POST', {});
    expect(imported.state).toBe('completed');
    expect(imported.report.warnings).toContainEqual(expect.objectContaining({
        detail: expect.stringContaining('Retain a workspace backup for the full attachment history.'),
    }));
    const copy = (await ok('/api/pages')).items.find((item: { id: string; title: string }) => item.id !== pageId && item.title === 'Byte selections');
    const blocks = (await ok(`/api/pages/${copy.id}`)).blocks;
    expect(blocks.map((block: { attachment: { name: string; contentType: string } }) => [block.attachment.name, block.attachment.contentType]))
        .toEqual([['policy.txt', 'text/plain'], ['updated.csv', 'text/csv']]);
    expect(await (await request(blocks[0].attachment.url)).text()).toBe('original bytes');
    expect(await (await request(blocks[1].attachment.url)).text()).toBe('policy,updated');
});
