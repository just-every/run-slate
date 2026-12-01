import { env } from 'cloudflare:test';
import { expect } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { createApi } from '../../../src/core/app/hono';
import { resetDeployment } from '../setup/reset-deployment';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';

export async function diagramCase() {
  await resetDeployment();
  const api = createApi();
  const nativeEnv = { ...env, SLATE_PROFILE: undefined, PUBLIC_PAGE_HOST: 'slate.test' };
  const origin = 'https://slate.test';
  const { workspaceId } = await seedWorkspace();
  const owner = await seedMember(workspaceId, { role: 'owner', displayName: 'Diagram Owner', email: 'diagram-owner@slate.test', isSetupOwner: true });
  const member = await seedMember(workspaceId, { role: 'member', displayName: 'Diagram Viewer', email: 'diagram-member@slate.test' });
  const cookie = await sessionFor(owner.memberId, { freshProof: true });
  const request = (method: string, path: string, body?: unknown, session = cookie) => api.request(origin + path, {
    method, headers: { cookie: session, origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, nativeEnv);
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await request(method, path, body);
    const json = await response.json<any>();
    expect(response.status, JSON.stringify(json)).toBe(200);
    return json;
  };
  const first = (await send('POST', '/api/workspace/first-run', {
    operationKey: crypto.randomUUID(), workspaceName: 'Operations', containerName: 'Diagrams', pageTitle: 'Start',
  })).value;
  const pageId = (await send('POST', '/api/pages', {
    operationKey: crypto.randomUUID(), containerId: first.containerId, title: 'Assembly',
  })).value.pageId;
  await send('POST', '/api/sharing', {
    operationKey: crypto.randomUUID(), targetKind: 'page', targetId: pageId,
    principalKind: 'member', principalId: owner.memberId, level: 'full',
  });
  const pagePath = `/api/pages/${pageId}`;
  const blockId = crypto.randomUUID();
  const source = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
  const preview = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" onload="alert(1)"><script>alert(1)</script><rect width="120" height="40" fill="url(https://outside.example/paint)"/><text x="10" y="20">Assembly</text><image href="https://outside.example/pixel"/><use href="/private.svg"/><foreignObject><div>Unsafe HTML</div></foreignObject></svg>';
  const blank = (await send('PUT', `${pagePath}/blocks`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: (await send('GET', pagePath)).page.revisionId,
    blocks: [{ id: blockId, blockType: 'diagram', treePosition: 'a', content: { source: null, preview: null } }],
  })).value.blocks[0];
  const update = (content: { source: string; preview: string }) => ({
    operationKey: crypto.randomUUID(), expectedRevisionId: blank.revisionId, content,
  });
  const blockPath = `${pagePath}/blocks/${blockId}`;
  const invalid = await request('PATCH', blockPath, update({ source, preview: '<!DOCTYPE svg><svg/>' }));
  expect(invalid.status).toBe(400);
  expect((await invalid.json<any>()).code).toBe('INVALID_DIAGRAM');
  const saved = await send('PATCH', blockPath, update({ source, preview }));
  expect(saved.value.blockRevisionId).not.toBe(blank.revisionId);
  const stored = (await send('GET', pagePath)).blocks[0];
  expect(stored.content.source).toBe(source);
  expect(stored.content.preview).toContain('Assembly');
  expect(stored.content.preview).not.toMatch(/outside\.example|onload|script|foreignObject|private\.svg/);
  expect((await request('PATCH', blockPath, update({ source, preview }))).status).toBe(409);

  const asset = `/p/assembly/diagrams/${blockId}`;
  const publishedPreview = () => request('GET', `${asset}/preview.svg`, undefined, '');
  expect((await publishedPreview()).status).toBe(404);
  let doc = await send('GET', pagePath);
  if (doc.workingRevisionId !== doc.publishedRevisionId) {
    await send('POST', `${pagePath}/publish`, { operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId });
    doc = await send('GET', pagePath);
  }
  const expose = (revoke: boolean) => send('POST', `/api/publishing/${pageId}`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId,
    host: new URL(origin).host, slug: 'assembly', revoke,
  });
  await expose(false);
  // A restored archive can contain a valid but unnormalized SVG. Check
  // both reader-facing representations using the bytes in that snapshot.
  await env.DB.prepare('UPDATE page_revisions SET body_json=? WHERE id=?')
    .bind(JSON.stringify([{ ...stored, content: { source, preview } }]), doc.publishedRevisionId).run();
  const word = await request('POST', '/api/exports/readable', { id: pageId, scope: 'page', format: 'docx' });
  expect(word.status).toBe(200);
  const entries = unzipSync(new Uint8Array(await word.arrayBuffer()));
  expect(strFromU8(entries['word/media/image1.svg']!)).toBe(stored.content.preview);
  const image = await publishedPreview();
  expect(image.headers.get('content-type')).toContain('image/svg+xml');
  expect(await image.text()).toBe(stored.content.preview);
  const file = await request('GET', `${asset}/source.drawio`, undefined, '');
  expect(file.headers.get('content-disposition')).toBe('attachment; filename="diagram.drawio"');
  expect(file.headers.get('x-content-type-options')).toBe('nosniff');
  expect(new TextDecoder().decode(await file.arrayBuffer())).toBe(source);

  await send('PUT', `/api/sharing/pages/${pageId}/inheritance`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId, restricted: true,
  });
  const outside = await sessionFor(member.memberId);
  expect((await request('GET', pagePath, undefined, outside)).status).toBe(404);
  expect((await request('POST', '/api/exports/readable', { id: pageId, scope: 'page', format: 'docx' }, outside)).status).toBe(404);
  doc = await send('GET', pagePath);
  await expose(true);
  expect((await publishedPreview()).status).toBe(404);
  expect((await request('GET', `${asset}/source.drawio`, undefined, '')).status).toBe(404);
}
