import { env } from 'cloudflare:test';
import { expect, test } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import type { AppBindings } from '../../../src/core/app/types';
import { decodeArchive } from '../../../src/core/features/portability/archive';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';
import { resetDatabase } from '../setup/reset-database';
import { searchFixture } from './route-fixture';

test('Browser extension routes use owner configuration and current native search authority', async () => {
  const { cookies, page, sql } = await searchFixture(env.DB);
  const app = createApi();
  const base = 'http://localhost:8787';
  const path = '/api/search/extension';
  const request = async (route: string, actor: string, body?: object, origin = base) => {
    const response = await app.fetch(new Request(base + path + route, {
      method: body ? 'PUT' : 'GET',
      headers: {
        host: new URL(base).host,
        ...(cookies[actor] ? { cookie: cookies[actor] } : {}),
        ...(body ? { 'content-type': 'application/json', origin } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }), { ...env, APP_URL: base, LOCAL_DEVELOPMENT: 'true', MAIL_PROVIDER: 'development', SLATE_PROFILE: undefined } as AppBindings);
    return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
  };
  expect((await request('/settings', 'anonymous')).status).toBe(401);
  expect((await request('/results?q=Aurora', 'anonymous')).status).toBe(401);
  expect((await request('/download', 'anonymous')).status).toBe(401);
  expect((await request('/settings', 'reader')).body).toEqual({ origins: [], revisionId: null });
  const update = { operationKey: 'extension-allowlist-1', expectedRevisionId: null, origins: ['https://support.example.test'] };
  expect((await request('/settings', 'reader', update)).status).toBe(403);
  expect((await request('/settings', 'owner', update, 'https://support.example.test')).status).toBe(403);
  expect((await request('/settings', 'owner', update)).body).toMatchObject({ code: 'STEP_UP_REQUIRED' });
  await sql("UPDATE sessions SET kind='native',authority_version=1,proof_at=?,proof_version=1 WHERE id='owner'", Date.now());
  for (const origin of ['https://*.example.test', 'https://support.example.test/cases', 'https://user@support.example.test', 'http://support.example.test']) {
    expect((await request('/settings', 'owner', { ...update, origins: [origin] })).status).toBe(400);
  }
  const saved = await request('/settings', 'owner', update);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect(await request('/settings', 'owner', update)).toEqual(saved);
  expect((await request('/settings', 'owner', { ...update, operationKey: 'extension-stale-update', origins: [] })).status).toBe(409);
  expect(await request('/settings', 'reader')).toMatchObject({ status: 200, body: { origins: update.origins }, cache: 'no-store' });

  await page('readable', 'A readable page', { title: 'Aurora public guide' });
  await page('restricted', 'An owner-only marker', { title: 'Aurora restricted handbook', restricted: true });
  await sql("INSERT INTO page_grants(id,page_id,principal_kind,principal_id,level,created_at,updated_at) VALUES('owner-only','restricted','member','owner','full',?,?)", new Date().toISOString(), new Date().toISOString());
  for (const params of ['q=Aurora', 'title=Aurora%20%7C%20Support']) {
    expect(await request('/results?' + params, 'reader')).toEqual({
      status: 200, body: { items: [{ title: 'Aurora public guide', href: '/app/pages/readable', kind: 'page', verified: false }] }, cache: 'no-store',
    });
    expect((await request('/results?' + params, 'owner')).body).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ title: 'Aurora restricted handbook' }),
    ]) });
  }
  expect((await request('/results?title=private+marker&origin=https%3A%2F%2Fsupport.example.test', 'reader')).status).toBe(400);
  expect((await request('/results?q=Aurora&q=Aurora', 'reader')).status).toBe(400);
  expect((await request('/results?title=uniqueExternalTitle', 'reader')).body).toEqual({ items: [] });
  expect(await env.DB.prepare('SELECT count(*) AS count FROM analytics_no_result_searches').first('count')).toBe(0);
  expect(await env.DB.prepare('SELECT count(*) AS count FROM discovery_snapshots').first('count')).toBe(0);

  await sql("UPDATE container_grants SET revoked_at=? WHERE id='reader'", new Date().toISOString());
  expect((await request('/results?q=Aurora', 'reader')).body).toEqual({ items: [] });
  await sql("UPDATE sessions SET revoked_at=? WHERE id='reader'", new Date().toISOString());
  expect((await request('/results?title=Aurora', 'reader')).status).toBe(401);
});

test('Browser extension allowlist and revision survive native backup and restore', async () => {
  const app = createApi();
  const origin = new URL(String(env.APP_URL)).origin;
  const bindings = { ...env, SLATE_PROFILE: undefined } as AppBindings;
  const settingsPath = '/api/search/extension/settings';
  const origins = ['https://support.example.invalid', 'https://support.example.invalid:8443'];
  const owner = { email: 'portability-owner@example.invalid', displayName: 'Owner', role: 'owner', isSetupOwner: true } as const;
  const bootstrap = async () => {
    const { workspaceId } = await seedWorkspace();
    return (await seedMember(workspaceId, owner)).memberId;
  };
  const request = (path: string, cookie: string, init: RequestInit = {}) =>
    app.request(origin + path, { ...init, headers: { cookie, origin, ...init.headers } }, bindings);
  const json = (method: string, body: object): RequestInit => ({
    method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  });

  await resetDatabase(env.DB);
  const memberId = await bootstrap();
  const cookie = await sessionFor(memberId, { freshProof: true });
  const saved = await request(settingsPath, cookie, json('PUT', { operationKey: crypto.randomUUID(), expectedRevisionId: null, origins }));
  expect(saved.status).toBe(200);
  const { value } = await saved.json() as { value: { origins: string[]; revisionId: string } };
  expect(value).toEqual({ origins, revisionId: expect.any(String) });

  const exported = await request('/api/exports/workspace', cookie, json('POST', { operationKey: crypto.randomUUID() }));
  expect(exported.status).toBe(200);
  const { id } = await exported.json() as { id: string };
  const download = await request(`/api/exports/${id}/download`, cookie);
  expect(download.status).toBe(200);
  const bytes = await download.arrayBuffer();
  const { manifest } = await decodeArchive(new Uint8Array(bytes));
  const revision = manifest.tables.core_entity_revisions?.find(row => row.id === value.revisionId);
  expect(revision).toMatchObject({ entity_kind: 'extension-configuration' });
  expect(JSON.parse(String(revision?.content_json))).toEqual({ origins, configurationSequence: 1 });

  await resetDatabase(env.DB);
  const targetCookie = await sessionFor(await bootstrap(), { freshProof: true });
  expect(await (await request(settingsPath, targetCookie)).json()).toEqual({ origins: [], revisionId: null });
  const form = new FormData();
  form.set('file', new File([bytes], 'workspace.zip', { type: 'application/zip' }));
  const restored = await request('/api/exports/restore', targetCookie, { method: 'POST', body: form });
  expect(restored.status, await restored.clone().text()).toBe(200);
  expect(await restored.json()).toMatchObject({ state: 'completed' });
  const restoredCookie = await sessionFor(memberId, { freshProof: true });
  expect(await (await request(settingsPath, restoredCookie)).json()).toEqual(value);
});
