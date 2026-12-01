import { env } from 'cloudflare:test';
import { expect, test } from 'vitest';
import { unzipSync } from 'fflate';
import { createApi } from '../../../src/core/app/hono';
import { resetDeployment } from '../setup/reset-deployment';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';
import { imageBytes } from './word-export-fixture';

test('readable archives restore custom values and attachment ownership, and report a record exported without its database', async () => {
  const api = createApi();
  const origin = 'https://slate.test';
  const bindings = { ...env, SLATE_PROFILE: undefined };
  let cookie: string;
  const request = (method: string, path: string, body?: FormData | object) =>
    api.request(origin + '/api' + path, {
      method,
      headers: { origin, cookie, ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body),
    }, bindings);
  const json = async (method: string, path: string, body?: FormData | object) => {
    const response = await request(method, path, body);
    const data = await response.json<any>();
    expect(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(data)}`).toBe(true);
    return data;
  };
  const change = async (path: string, body: object) =>
    (await json('POST', path, { ...body, operationKey: crypto.randomUUID() })).value;
  const setup = async (name: string) => {
    await resetDeployment();
    const { workspaceId } = await seedWorkspace();
    const { memberId } = await seedMember(workspaceId, {
      role: 'owner', email: 'owner@slate.test', displayName: 'Warehouse owner', isSetupOwner: true,
    });
    cookie = await sessionFor(memberId, { freshProof: true });
    const { containerId } = await change('/workspace/first-run', {
      workspaceName: name, containerName: 'Warehouse', pageTitle: 'Welcome',
    });
    return { workspaceId, containerId };
  };

  const source = await setup('Original');
  const database = await change('/databases', { containerId: source.containerId, title: 'Returns intake' });
  const field = { id: crypto.randomUUID(), name: 'Inspection station', type: 'text', config: {}, position: 0 };
  const saved = await change(`/databases/${database.id}/fields`, { expectedRevisionId: database.revisionId, field });
  const fileField = { id: crypto.randomUUID(), name: 'Inspection image', type: 'file', config: {}, position: 1 };
  await change(`/databases/${database.id}/fields`, { expectedRevisionId: saved.revisionId, field: fileField });
  const record = await change(`/databases/${database.id}/records`, {
    title: 'Rain shell inspection', values: { [field.id]: 'Breakwater' },
  });
  const form = new FormData();
  form.set('operationKey', crypto.randomUUID());
  form.set('pageId', record.pageId);
  form.set('file', new File([new Uint8Array(imageBytes)], 'zipper.png', { type: 'image/png' }));
  const attachment = (await json('POST', '/media', form)).value;
  const recordPath = `/databases/${database.id}/records/${record.pageId}`;
  const current = await json('GET', recordPath);
  await json('PATCH', recordPath, {
    operationKey: crypto.randomUUID(), expectedRevisionId: current.revisionId, values: { [fileField.id]: [attachment.id] },
  });
  const exportArchive = async (scope: 'workspace' | 'page', id: string) => {
    const response = await request('POST', '/exports/readable', { scope, id, format: 'markdown' });
    expect(response.status).toBe(200);
    return new Uint8Array(await response.arrayBuffer());
  };
  const workspace = await exportArchive('workspace', source.workspaceId);
  const single = await exportArchive('page', record.pageId);
  const singleEntries = unzipSync(single);
  expect(new TextDecoder().decode(singleEntries[`records/${record.pageId}.csv`])).toContain('Breakwater');
  expect(singleEntries[`media/${attachment.id}`]).toEqual(new Uint8Array(imageBytes));

  const destination = await setup('Destination');
  const importArchive = async (bytes: Uint8Array, name: string) => {
    const upload = new FormData();
    upload.set('operationKey', crypto.randomUUID());
    upload.set('format', 'slate-readable');
    upload.set('file', new File([new Uint8Array(bytes)], name, { type: 'application/zip' }));
    const job = await json('POST', '/imports', upload);
    const result = await json('POST', `/imports/${job.id}/run`, {});
    expect(result.state).toBe('completed');
    return result;
  };
  const full = await importArchive(workspace, 'workspace.zip');
  expect(full.counts).toMatchObject({ databases: 1, records: 1, files: 1 });
  expect(full.report.unmapped).toEqual([expect.objectContaining({
    kind: 'record', sourceId: record.pageId, label: fileField.name,
    detail: expect.stringContaining('Source references remain in the original archive'),
  })]);
  const { items: [copiedDatabase] } = await json('GET', '/databases');
  const { fields: [copiedField, copiedFileField] } = await json('GET', `/databases/${copiedDatabase.id}`);
  expect(copiedField.name).toBe(field.name);
  const { items: search } = await json('GET', '/search?q=Breakwater');
  const copiedRecord = search.find((item: { title: string }) => item.title === 'Rain shell inspection');
  expect(copiedRecord.id).not.toBe(record.pageId);
  const { values } = await json('GET', `/databases/${copiedDatabase.id}/records/${copiedRecord.id}`);
  expect(values[copiedField.id]).toBe('Breakwater');
  expect(values[copiedFileField.id]).toEqual([]);
  const { id: copiedFile } = (await env.DB.prepare('SELECT id FROM files WHERE page_id=? AND original_name=?')
    .bind(copiedRecord.id, 'zipper.png').first<{ id: string }>())!;
  const media = await request('GET', `/media/${copiedFile}`);
  expect(media.status).toBe(200);
  expect(new Uint8Array(await media.arrayBuffer())).toEqual(new Uint8Array(imageBytes));
  const { memberId: outsider } = await seedMember(destination.workspaceId, {
    role: 'member', email: 'outside@slate.test', displayName: 'Outside reader',
  });
  const ownerCookie = cookie;
  cookie = await sessionFor(outsider);
  expect((await request('GET', `/media/${copiedFile}`)).status).toBe(404);
  expect((await json('GET', '/search?q=Breakwater')).items).toEqual([]);
  cookie = ownerCookie;

  const partial = await importArchive(single, 'record.zip');
  expect(partial.counts).toMatchObject({ pages: 1, databases: 0, records: 0, files: 1 });
  expect(partial.report.unmapped).toEqual([expect.objectContaining({
    kind: 'record', sourceId: record.pageId, label: 'Rain shell inspection',
    detail: expect.stringContaining(field.id),
  })]);
});
