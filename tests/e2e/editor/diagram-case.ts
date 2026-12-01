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
    method, headers: { cookie: session, origin, ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }) },
    body: body instanceof FormData ? body : JSON.stringify(body),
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
  const preview = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" onload="alert(1)"><script>alert(1)</script><rect width="120" height="40" fill="url(https://outside.example/paint)"/><text x="10" y="20" font-weight="bold">Assembly</text><rect x="25" y="5" width="20" height="30"/><image href="https://outside.example/pixel"/><use href="/private.svg"/><foreignObject><div>Unsafe HTML</div></foreignObject></svg>';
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

  const asset = `/p/production%2Fassembly/diagrams/${blockId}`;
  const publishedPreview = () => request('GET', `${asset}/preview.svg`, undefined, '');
  expect((await publishedPreview()).status).toBe(404);
  let doc = await send('GET', pagePath);
  if (doc.workingRevisionId !== doc.publishedRevisionId) {
    await send('POST', `${pagePath}/publish`, { operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId });
    doc = await send('GET', pagePath);
  }
  const expose = (revoke: boolean) => send('POST', `/api/publishing/${pageId}`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId,
    host: new URL(origin).host, slug: 'production/assembly', revoke,
  });
  await expose(false);
  const publicDocument = await request('GET', '/p/production/assembly', undefined, '');
  expect(publicDocument.status).toBe(200);
  const publicHTML = await publicDocument.text();
  expect(publicHTML).toContain(`${asset}/preview.svg?revision=${doc.publishedRevisionId}`);
  expect(publicHTML).toContain(`${asset}/source.drawio?revision=${doc.publishedRevisionId}`);
  expect((await request('GET', `${asset}/preview.svg?revision=unknown`, undefined, '')).status).toBe(404);
  // A restored archive can contain a valid but unnormalized SVG. Check
  // both reader-facing representations using the bytes in that snapshot.
  await env.DB.prepare('UPDATE page_revisions SET body_json=? WHERE id=?')
    .bind(JSON.stringify([{ ...stored, content: { source, preview } }]), doc.publishedRevisionId).run();
  const word = await request('POST', '/api/exports/readable', { id: pageId, scope: 'page', format: 'docx' });
  expect(word.status).toBe(200);
  const wordBytes = new Uint8Array(await word.arrayBuffer());
  const entries = unzipSync(wordBytes);
  expect(strFromU8(entries['word/media/image1.svg']!)).toBe(stored.content.preview);
  const image = await publishedPreview();
  expect(image.headers.get('content-type')).toContain('image/svg+xml');
  expect(await image.text()).toBe(stored.content.preview);
  const file = await request('GET', `${asset}/source.drawio`, undefined, '');
  expect(file.headers.get('content-disposition')).toBe('attachment; filename="diagram.drawio"');
  expect(file.headers.get('x-content-type-options')).toBe('nosniff');
  expect(new TextDecoder().decode(await file.arrayBuffer())).toBe(source);

  const importIntoPage = async (format: string, extension: string, bytes: Uint8Array) => {
    const target = (await send('POST', '/api/pages', {
      operationKey: crypto.randomUUID(), containerId: first.containerId, title: 'Imported diagram',
    })).value.pageId;
    const path = `/api/pages/${target}`;
    const form = new FormData();
    form.set('operationKey', crypto.randomUUID());
    form.set('format', format);
    form.set('destinationPageId', target);
    form.set('expectedRevisionId', (await send('GET', path)).page.revisionId);
    form.set('file', new File([new Uint8Array(bytes)], `diagram.${extension}`));
    const job = await send('POST', '/api/imports', form);
    expect((await send('POST', `/api/imports/${job.id}/run`, {})).state).toBe('completed');
    return (await send('GET', path)).blocks;
  };
  const wordImage = (await importIntoPage('docx', 'docx', wordBytes)).find((block: any) => block.blockType === 'media');
  expect(wordImage.content).toMatchObject({ kind: 'image', alt: 'Diagram' });
  const inlineImage = await request('GET', `${wordImage.content.source.url}?display=${wordImage.id}`);
  expect(inlineImage.status).toBe(200);
  expect(await inlineImage.text()).toBe(stored.content.preview);

  for (const format of ['markdown', 'html', 'pdf']) {
    const archive = await request('POST', '/api/exports/readable', { id: pageId, scope: 'page', format });
    expect(archive.status).toBe(200);
    const bytes = new Uint8Array(await archive.arrayBuffer());
    const files = unzipSync(bytes);
    const path = `diagrams/${pageId}-1`;
    expect(strFromU8(files[`${path}.svg`]!)).toBe(stored.content.preview);
    expect(strFromU8(files[`${path}.drawio`]!)).toBe(source);
    const document = strFromU8(files[`pages/${pageId}.${format === 'markdown' ? 'md' : 'html'}`]!);
    expect(document).toContain(`../${path}.svg`);
    expect(document).toContain(`../${path}.drawio`);
    if (format === 'pdf')
      expect(JSON.parse(strFromU8(files['slate-readable.json']!)).report).toContainEqual(expect.stringContaining('accompanying HTML'));
    if (format === 'html') {
      const restored = (await importIntoPage('slate-readable', 'zip', bytes)).find((block: any) => block.blockType === 'diagram');
      expect(restored.content).toEqual(stored.content);
    }
  }

  await send('PUT', `/api/sharing/pages/${pageId}/inheritance`, {
    operationKey: crypto.randomUUID(), expectedRevisionId: doc.page.revisionId, restricted: true,
  });
  const outside = await sessionFor(member.memberId);
  expect((await request('GET', pagePath, undefined, outside)).status).toBe(404);
  expect((await request('POST', '/api/exports/readable', { id: pageId, scope: 'page', format: 'docx' }, outside)).status).toBe(404);
  const otherWorkspace = await seedWorkspace({ name: 'Separate company' });
  const otherOwner = await seedMember(otherWorkspace.workspaceId, { role: 'owner', email: 'external-owner@slate.test', displayName: 'External Owner' });
  const external = await sessionFor(otherOwner.memberId, { freshProof: true });
  expect((await request('GET', pagePath, undefined, external)).status).toBe(401);
  expect((await request('POST', '/api/exports/readable', { id: pageId, scope: 'page', format: 'docx' }, external)).status).toBe(401);
  doc = await send('GET', pagePath);
  await expose(true);
  expect((await publishedPreview()).status).toBe(404);
  expect((await request('GET', `${asset}/source.drawio`, undefined, '')).status).toBe(404);
}
