import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';
import { resetDatabase } from '../setup/reset-database';

const headline = 'moves a Confluence Cloud space and active roster through the native HTTP doors with reconciled losses and an unchanged replay';
const origin = 'https://slate.test';
const rosterPath = '/api/imports/confluence-roster';
const sourceId = (number: number) => `700001:5cb480ea-05c7-4525-8821-${String(number).padStart(12, '0')}`;

it(headline, async () => {
  await resetDatabase(env.DB);
  const { workspaceId } = await seedWorkspace({ name: 'Northwind' });
  const { memberId: owner } = await seedMember(workspaceId, { role: 'owner', email: 'ops-owner@example.com', displayName: 'Ops Owner' });
  const ownerSession = await sessionFor(owner, { freshProof: true });
  const staleOwnerSession = await sessionFor(owner);
  const app = createApi();
  const request = (path: string, init: RequestInit = {}, session = ownerSession) =>
    app.request(origin + path, { ...init, headers: { Origin: origin, Cookie: session, ...init.headers } }, env);
  const load = async (path: string, init?: RequestInit, session?: string) => {
    const response = await request(path, init, session);
    const result = await response.json() as any;
    expect(response.status, result.message).toBe(200);
    return result;
  };
  const post = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const scalar = (sql: string) => env.DB.prepare(sql).first<number>('n');
  const files = (env as typeof env & { TEST_IMPORT_FIXTURES: Fetcher }).TEST_IMPORT_FIXTURES;
  const file = async (name: string) => {
    const response = await files.fetch('https://fixtures/' + name);
    expect(response.status).toBe(200);
    return response.arrayBuffer();
  };
  const [archive, roster] = await Promise.all([file('northwind-ops.zip'), file('users.csv')]);
  const rosterRequest = (fingerprint?: string) => ({
    method: 'POST',
    headers: { 'Content-Type': 'text/csv', 'X-Confluence-Site': 'northwind.atlassian.net',
      'X-Confluence-Role-Column': 'Role - Confluence - northwind',
      ...(fingerprint ? { 'X-Import-Fingerprint': fingerprint } : {}) },
    body: roster,
  });

  const rosterPreview = await load(rosterPath + '/preview', rosterRequest());
  expect(rosterPreview.counts).toEqual({ input: 73, toCreate: 66, active: 1, notCarried: 6 });
  expect(await scalar("SELECT count(*) AS n FROM members WHERE status='active'")).toBe(1);
  expect((await request(rosterPath + '/apply', rosterRequest(rosterPreview.fingerprint), staleOwnerSession)).status).toBe(403);
  expect(await scalar('SELECT count(*) AS n FROM mail_deliveries')).toBe(0);
  expect(await scalar('SELECT count(*) AS n FROM invitations')).toBe(0);

  const upload = (name = 'northwind-ops.zip') => load('/api/imports/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip', 'X-Import-Metadata': encodeURIComponent(JSON.stringify({
      operationKey: 'confluence-cloud:' + 'a'.repeat(64), format: 'confluence-space', name, sizeBytes: archive.byteLength,
    })) },
    body: archive,
  });
  const { id } = await upload();
  const route = '/api/imports/' + id;
  let job = await load(route + '/preview', post({}));
  expect(job.report.sourceRows).toEqual({
    spaces: 1, content: 103, bodycontent: 102, user_mapping: 71, label: 1, content_label: 1,
    content_permissions: 6, spacepermissions: 1, spacerole_assignments: 1,
  });
  expect(job.report.counts).toMatchObject({ containers: 1, pages: 98, files: 0, versions: 197 });
  expect(await scalar('SELECT count(*) AS n FROM pages')).toBe(0);
  const rosterReceipt = await load(rosterPath + '/apply', rosterRequest(rosterPreview.fingerprint));
  expect(rosterReceipt.counts).toEqual({ input: 73, toCreate: 0, active: 67, notCarried: 6 });
  expect(rosterReceipt.entries.filter((item: any) => item.outcome === 'not-carried').map((item: any) => [item.sourceId, item.reason])).toEqual([
    [sourceId(68), 'source-user-not-active'], [sourceId(69), 'source-user-not-active'],
    [sourceId(70), 'confluence-role-needs-review'], [sourceId(71), 'no-confluence-access'],
    [sourceId(72), 'duplicate-user-id'], [sourceId(72), 'duplicate-user-id'],
  ]);
  const customer = rosterReceipt.entries.find((item: any) => item.sourceId === sourceId(2)).memberId;
  const customerSession = await sessionFor(customer);
  const otherSession = await sessionFor(rosterReceipt.entries.find((item: any) => item.sourceId === sourceId(3)).memberId);
  expect((await request(rosterPath + '/preview', rosterRequest(), customerSession)).status).toBe(403);
  expect(await load('/api/members/current', undefined, customerSession)).toMatchObject({ id: customer, displayName: 'Amélie Ōta', role: 'member', memberKind: 'member' });
  expect((await load('/api/members')).items).toHaveLength(67);

  const mappings = rosterReceipt.entries.filter((entry: any) => entry.memberId).map((entry: any) => ({
    sourceId: 'confluence-member:' + entry.sourceId, kind: 'member', targetId: entry.memberId,
  }));
  job = await load(route + '/preview', post({ mappings }));
  expect(job.report.access).toMatchObject({ restrictedPages: 6, mappedLiveGrants: 6, unresolvedRestrictedPages: 0, historicalMembers: 4 });
  job = await load(route + '/apply', post({ fingerprint: job.report.fingerprint }));
  for (let attempt = 0; attempt < 100 && job.state !== 'completed'; attempt++) {
    job = await load(route + '/resume', post({}));
  }
  expect(job.state).toBe('completed');
  const section = async (kind: string) => {
    const entries = [];
    for (let page = 0; page < job.report.sections[kind].pages; page++) entries.push(...(await load(route + '/report/' + kind + '?page=' + page)).items);
    return entries;
  };
  const [created, losses] = await Promise.all([section('created'), section('unmapped')]);
  for (const id of ['confluence-content:71101', 'confluence-content:71104', 'confluence-attachment:71105', 'confluence-content:71106', 'confluence-space-permission:75000', 'confluence-space-role:75001']) {
    expect(losses.find(item => item.sourceId === id)?.label).toBeTruthy();
  }
  expect(losses.some(item => item.sourceId === 'confluence-page:71004' && item.label.includes('ambiguous title'))).toBe(true);
  expect(losses.some(item => item.sourceId === 'confluence-page:71005' && item.label.includes('page the export does not carry'))).toBe(true);
  expect(await scalar('SELECT count(*) AS n FROM containers')).toBe(1);
  expect(await scalar('SELECT count(*) AS n FROM pages')).toBe(98);
  expect(await scalar('SELECT count(*) AS n FROM page_revisions WHERE ordinal IS NOT NULL')).toBe(99);
  expect(await scalar("SELECT count(*) AS n FROM pages WHERE lifecycle='archived' AND archived_at IS NOT NULL")).toBe(1);
  expect(await scalar("SELECT count(*) AS n FROM pages WHERE lifecycle='draft' AND published_revision_id IS NULL")).toBe(1);
  expect(await scalar('SELECT count(*) AS n FROM files')).toBe(0);
  expect(await scalar('SELECT count(*) AS n FROM page_labels')).toBe(1);
  expect(await scalar("SELECT count(*) AS n FROM page_grants WHERE principal_kind='member' AND level='view'")).toBe(6);
  expect(await scalar("SELECT count(*) AS n FROM members WHERE status='historical'")).toBe(4);
  const pageId = (id: number) => created.find(item => item.kind === 'page' && item.sourceId === 'confluence-page:' + id)?.targetId;
  const samples = [
    [71001, 'Café 東京 — launch', 'Crème brûlée & 東京 ☕', 71000, 'Departed Writer'],
    [71002, 'Shift handover', 'Night handover · Los Angeles to Kolkata.', 71000, 'Amélie Ōta'],
    [71003, 'Incident log', 'Café incident log · '.repeat(290) + 'FIN DU JOURNAL', 71000, 'Amélie Ōta'],
    [71004, 'Runbook', 'Operations copy.', 71000, 'Amélie Ōta'],
    [71005, 'Runbook', 'Warehouse copy.', 71002, 'Amélie Ōta'],
  ] as const;
  for (const [id, title, body, parent, author] of samples) {
    const path = '/api/pages/' + pageId(id);
    for (const session of [ownerSession, customerSession]) {
      const data = await load(path, undefined, session);
      expect(data).toMatchObject({
        page: { title, lifecycle: 'live' }, parentPageId: pageId(parent), authorDisplayName: author,
        createdAt: '2025-03-07T01:12:13.000Z', updatedAt: '2025-11-02T06:30:00.000Z',
        properties: { labels: id === 71001 ? ['launch'] : [] },
      });
      const text = data.blocks[0].content.text.map((part: { text: string }) => part.text).join('');
      expect(text).toBe(body);
      if (id === 71001) expect(data.blocks.some((block: any) => block.content.url === '/app/pages/' + pageId(71002))).toBe(true);
    }
    expect((await request(path, {}, otherSession)).status).toBe(404);
    expect((await request(path, {}, '')).status).toBe(401);
  }
  expect((await load('/api/pages/' + pageId(71102), undefined, customerSession)).page.lifecycle).toBe('draft');
  expect((await request('/api/pages/' + pageId(71102), {}, otherSession)).status).toBe(404);
  const versions = await load('/api/revisions/' + pageId(71001));
  expect(versions.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ ordinal: 1, label: 'Initial draft', authorDisplayName: 'Departed Writer', createdAt: '2025-11-02T06:30:00.000Z' }),
    expect.objectContaining({ ordinal: 2, label: 'Translate launch notes', authorDisplayName: 'Amélie Ōta', createdAt: '2025-11-02T06:30:00.000Z' }),
  ]));
  const old = await load('/api/revisions/' + pageId(71001) + '/' + versions.items.find((item: any) => item.ordinal === 1).id);
  expect(old.properties.title).toBe('Café launch (old)');

  const snapshot = async () => Promise.all(['pages', 'page_revisions', 'members', 'federation_imports', 'operation_receipts', 'activity_entries', 'invitations', 'mail_deliveries']
    .map(table => scalar('SELECT count(*) AS n FROM ' + table)));
  const before = await snapshot();
  const repeatRoster = await load(rosterPath + '/preview', rosterRequest());
  expect((await load(rosterPath + '/apply', rosterRequest(repeatRoster.fingerprint))).counts).toEqual(rosterReceipt.counts);
  expect(await upload()).toEqual({ id, state: 'completed' });
  expect(await upload('renamed-space.zip')).toEqual({ id, state: 'completed' });
  expect((await load(route)).revisionId).toBe(job.revisionId);
  expect(await snapshot()).toEqual(before);
  expect(before.slice(-2)).toEqual([0, 0]);

  const removed = rosterReceipt.entries.find((item: any) => item.sourceId === sourceId(67)).memberId;
  await load('/api/members/remove', post({ operationKey: 'roster-removal-check', memberId: removed }));
  const afterRemoval = await load(rosterPath + '/preview', rosterRequest());
  expect(afterRemoval.counts).toEqual({ input: 73, toCreate: 0, active: 66, notCarried: 7 });
  expect(afterRemoval.entries.find((item: any) => item.sourceId === sourceId(67)).reason).toBe('previously-imported-member-changed');
  await load(rosterPath + '/apply', rosterRequest(afterRemoval.fingerprint));
  expect(await env.DB.prepare('SELECT status FROM members WHERE id=?').bind(removed).first('status')).toBe('removed');
}, 90_000);

it('keeps roster identity claims stable and rechecks membership before returning an old Apply receipt', async () => {
  await resetDatabase(env.DB);
  const { workspaceId } = await seedWorkspace();
  const { memberId } = await seedMember(workspaceId, { role: 'owner', email: 'owner@example.test', displayName: 'Owner' });
  const { memberId: existingId } = await seedMember(workspaceId, { role: 'member', email: 'first@example.test', displayName: 'First' });
  const cookie = await sessionFor(memberId, { freshProof: true });
  const stale = await sessionFor(memberId);
  const { workspaceId: otherWorkspace } = await seedWorkspace({ name: 'Another workspace' });
  const { memberId: otherMember } = await seedMember(otherWorkspace, { role: 'member', email: 'first@example.test', displayName: 'Another person' });
  const app = createApi();
  const csv = (id: string, email: string) => 'User ID,Email,User name,User status,Role - Confluence - site\n' +
    [id, email, 'Directory member', 'Active', 'User'].join(',');
  const request = async (body: string, fingerprint?: string, session = cookie) => {
    const result = await app.request(origin + rosterPath + (fingerprint ? '/apply' : '/preview'), {
      method: 'POST', body, headers: { Cookie: session, Origin: origin, 'Content-Type': 'text/csv',
        'X-Confluence-Site': 'site.atlassian.net', 'X-Confluence-Role-Column': 'Role - Confluence - site',
        ...(fingerprint ? { 'X-Import-Fingerprint': fingerprint } : {}) },
    }, env);
    return { status: result.status, body: await result.json() as any };
  };
  // A restored database can have case-distinct rows under the native UNIQUE index.
  await seedMember(workspaceId, { role: 'member', email: 'mixed@example.test', displayName: 'Lowercase member' });
  await seedMember(workspaceId, { role: 'member', email: 'Mixed@example.test', displayName: 'Mixed-case member' });
  const ambiguous = (await request(csv('case-collision', 'mixed@example.test'))).body;
  expect.soft(ambiguous.entries[0]).toMatchObject({ outcome: 'not-carried' });
  expect.soft(ambiguous.entries[0]).not.toHaveProperty('memberId');
  for (const [id, address] of [['first', 'first@example.test'], ['second', 'second@example.test']] as const) {
    const body = csv(id, address);
    const { fingerprint } = (await request(body)).body;
    expect.soft((await request(body, fingerprint, stale)).status).toBe(403);
    const applied = await request(body, fingerprint);
    expect(applied.status).toBe(200);
    const target = applied.body.entries[0].memberId;
    if (id === 'first') {
      expect(target).toBe(existingId);
      expect(target).not.toBe(otherMember);
    }
    expect((await request(body, fingerprint)).body.entries[0].memberId).toBe(target);
    const recycled = await request(csv(id + '-replacement', address));
    expect.soft(recycled.body.entries[0]).toMatchObject({ outcome: 'not-carried' });
    expect.soft(recycled.body.entries[0]).not.toHaveProperty('memberId');
    const removed = await app.request(origin + '/api/members/remove', { method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationKey: 'remove-member-' + id, memberId: target }) }, env);
    expect(removed.status).toBe(200);
    expect.soft((await request(body, fingerprint)).status).toBe(409);
  }
});
