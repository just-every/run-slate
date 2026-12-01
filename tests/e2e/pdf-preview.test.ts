import { env } from 'cloudflare:test';
import { PDFDocument } from 'pdf-lib';
import { expect, test } from 'vitest';
import { createApi } from '../../src/core/app/hono';
import { contentLimits } from '../../src/core/features/editor/limits';
import { seedMember, seedWorkspace, sessionFor } from './setup/fixtures';

test('PDF preview routes enforce the existing file and publication grants', async () => {
  const { workspaceId } = await seedWorkspace();
  const owner = await seedMember(workspaceId, { role: 'owner', email: ['pdf-owner', 'test.invalid'].join('@'), displayName: 'PDF owner' });
  const reader = await seedMember(workspaceId, { role: 'member', email: ['pdf-reader', 'test.invalid'].join('@'), displayName: 'PDF reader' });
  const ownerCookie = await sessionFor(owner.memberId), readerCookie = await sessionFor(reader.memberId);
  const origin = new URL(String(env.APP_URL)).origin;
  const publicOrigin = `https://${env.PUBLIC_PAGE_HOST}`;
  const api = createApi();
  function request(path: string, method = 'GET', body?: unknown, cookie = ownerCookie) {
    const headers = new Headers(cookie ? { cookie } : {});
    if (body && !(body instanceof FormData)) headers.set('content-type', 'application/json');
    return api.request((path.startsWith('/p/') ? publicOrigin : origin) + path, {
      method, headers, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    }, env);
  }
  async function json(path: string, method = 'GET', body?: unknown, cookie = ownerCookie) {
    const response = await request(path, method, body, cookie);
    expect(response.status, await response.clone().text()).toBe(200);
    return response.json<any>();
  }
  const operationKey = () => crypto.randomUUID();
  const space = (await json('/api/containers', 'POST', { operationKey: operationKey(), name: 'PDF custody', visibility: 'private' })).value;
  const pageId = (await json('/api/pages', 'POST', { operationKey: operationKey(), containerId: space.id, title: 'PDF grants' })).value.pageId;
  const page = `/api/pages/${pageId}`;
  const source = await PDFDocument.create();
  source.addPage();
  const bytes = new Uint8Array(await source.save());
  async function upload(file: File) {
    const form = new FormData();
    form.set('operationKey', operationKey());
    form.set('pageId', pageId);
    form.set('file', file);
    return (await json('/api/media', 'POST', form)).value;
  }
  const pdf = await upload(new File([bytes], 'Field notes.pdf', { type: 'application/pdf' }));
  const hidden = await upload(new File([bytes], 'Draft notes.pdf', { type: 'application/pdf' }));
  const plain = await upload(new File(['text'], 'Notes.txt', { type: 'text/plain' }));
  const preview = '?preview=pdf';
  expect((await request(pdf.url + preview, 'GET', undefined, readerCookie)).status).toBe(404);
  expect((await request(plain.url + preview)).status).toBe(404);
  const uploaded = await json(page);
  await json(page + '/blocks', 'PUT', {
    operationKey: operationKey(), expectedRevisionId: uploaded.page.revisionId,
    blocks: [{
      id: operationKey(), blockType: 'media', treePosition: '0',
      content: { kind: 'file', source: { fileId: pdf.id, url: pdf.url, name: pdf.name }, caption: '', alt: '' },
    }],
  });
  await json('/api/sharing', 'POST', {
    operationKey: operationKey(), targetKind: 'page', targetId: pageId,
    principalKind: 'member', principalId: reader.memberId, level: 'view',
  });
  expect((await request(hidden.url + preview, 'GET', undefined, readerCookie)).status).toBe(404);
  const readerView = await request(pdf.url + preview, 'GET', undefined, readerCookie);
  expect(readerView.status).toBe(200);
  expect(readerView.headers.get('content-type')).toMatch(/^text\/html/);
  expect(readerView.headers.get('cache-control')).toBe('private, no-store');
  expect(readerView.headers.get('content-security-policy')).toContain("sandbox allow-scripts allow-downloads; default-src 'none'");
  expect(readerView.headers.get('access-control-allow-origin')).toBeNull();

  const slug = 'pdf-grants', revision = (await json(page)).page.revisionId;
  const publication = { expectedRevisionId: revision, host: new URL(publicOrigin).host, slug };
  await json(`/api/publishing/${pageId}`, 'POST', { operationKey: operationKey(), ...publication });
  const publicMedia = `/p/${slug}/media`;
  expect((await request(`${publicMedia}/${hidden.id}${preview}`, 'GET', undefined, '')).status).toBe(404);
  const publicView = await request(`${publicMedia}/${pdf.id}${preview}&revision=${revision}`, 'GET', undefined, '');
  expect(publicView.status).toBe(200);
  expect(await publicView.text()).toContain('<template id="pdf-data">');
  const raw = await request(`${publicMedia}/${pdf.id}`, 'GET', undefined, '');
  expect(raw.headers.get('content-disposition')).toMatch(/^attachment;/);
  expect(raw.headers.get('x-content-type-options')).toBe('nosniff');
  expect(new Uint8Array(await raw.arrayBuffer())).toEqual(bytes);
  await json(`/api/publishing/${pageId}`, 'POST', { operationKey: operationKey(), ...publication, revoke: true });
  expect((await request(`${publicMedia}/${pdf.id}${preview}`, 'GET', undefined, '')).status).toBe(404);

  // An oversized original remains downloadable. The authorized viewer omits
  // the body before reading R2, so it can explain the preview limit cheaply.
  await env.DB.prepare('UPDATE files SET size_bytes=? WHERE id=?').bind(contentLimits.attachmentPreviewBytes + 1, pdf.id).run();
  const oversized = await request(pdf.url + preview);
  const notice = await oversized.text();
  expect(oversized.status).toBe(200);
  expect(notice).toContain('exceeds the 20 MiB preview limit');
  expect(notice).not.toContain('id="pdf-data"');
  expect((await request(pdf.url)).headers.get('content-disposition')).toMatch(/^attachment;/);
});
