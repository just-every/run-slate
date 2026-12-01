import { env } from 'cloudflare:test';
import { expect, test } from 'vitest';
import type { AppBindings } from '../../../src/core/app/types';
import { scheduledDiscovery } from '../../../src/core/features/notifications/jobs';
import { reviewFixture } from '../review/fixture';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';

test('CARD-003 — required reading replays assignment and acknowledgment and rechecks reminder access', async () => {
  const { cookies, now, page, request, sql } = await reviewFixture();
  const { workspaceId } = await seedWorkspace({ name: 'Other workspace' });
  const { memberId } = await seedMember(workspaceId, { email: 'other-owner@test.invalid', displayName: 'Other owner', role: 'owner' });
  cookies['other-owner'] = await sessionFor(memberId);
  await sql("INSERT INTO groups(id,workspace_id,name,created_at,updated_at,revision_id) VALUES('foreign-group',?,'Foreign group',?,?,'r')", workspaceId, now, now);
  // Native page access inherits the container grant throughout a deep tree.
  let parentPageId: string | undefined;
  for (let depth = 0; depth < 22; depth++) {
    const id = `reading-parent-${depth}`;
    await page(id, { parent: parentPageId });
    parentPageId = id;
  }
  const createPage = await request('owner', 'POST', '/api/pages', {
    operationKey: 'reading-page', containerId: 'c', parentPageId, title: 'Read this runbook',
  });
  expect(createPage.status).toBe(200);
  const pageId = createPage.data.value.pageId as string;
  const group = await request('owner', 'POST', '/api/groups', {
    operationKey: 'reading-group', name: 'Responders', memberIds: ['reader', 'denied'],
  });
  expect(group.status).toBe(200);
  const share = await request('owner', 'POST', '/api/sharing', {
    operationKey: 'reading-share', targetKind: 'page', targetId: pageId, principalKind: 'group',
    principalId: group.data.value.id, level: 'view',
  });
  expect(share.status).toBe(200);
  const input = { operationKey: 'reading-assignment', pageId, groupId: group.data.value.id, days: 2 };
  expect((await request('reader', 'POST', '/api/required-reading', input)).status).toBe(403);
  expect((await request('owner', 'POST', '/api/required-reading', { ...input, groupId: 'foreign-group' })).status).toBe(404);
  const assigned = await request('owner', 'POST', '/api/required-reading', input);
  expect(assigned.status).toBe(200);
  expect((await request('owner', 'POST', '/api/required-reading', input)).data).toEqual(assigned.data);
  expect((await request('owner', 'POST', '/api/required-reading', { ...input, days: 3 })).status).toBe(409);
  const { id, dueAt } = assigned.data.value;
  const report = '/api/required-reading/' + id;
  const acknowledge = report + '/acknowledge';
  const acknowledgment = { operationKey: 'reader-acknowledges' };
  // Native sign-in admits the installation's first workspace only. Make the second
  // workspace primary in the fixture so the route checks a valid foreign owner.
  await sql("UPDATE workspaces SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?", workspaceId);
  expect(await request('other-owner', 'GET', '/api/required-reading')).toMatchObject({ status: 200, data: { items: [] } });
  expect((await request('other-owner', 'GET', report)).status).toBe(404);
  expect((await request('other-owner', 'POST', acknowledge, acknowledgment)).status).toBe(404);
  expect((await request('other-owner', 'POST', report + '/resume-reminders', { operationKey: 'foreign-owner-resume' })).status).toBe(404);
  await sql("UPDATE workspaces SET created_at='2099-01-01T00:00:00.000Z' WHERE id=?", workspaceId);

  const inboxEvents = async (member: string) => (await request(member, 'GET', '/api/notifications')).data.items
    .filter((item: { reading?: { id: string } }) => item.reading?.id === id);
  expect(await inboxEvents('reader')).toMatchObject([{ event: 'required-reading', reading: { id, acknowledged: false } }]);
  expect(await inboxEvents('denied')).toHaveLength(1);
  expect((await request('guest', 'POST', acknowledge, acknowledgment)).status).toBe(404);
  expect((await request('reader', 'GET', report)).status).toBe(404);
  const acknowledged = await request('reader', 'POST', acknowledge, acknowledgment);
  expect(acknowledged.status).toBe(200);
  expect((await request('reader', 'POST', acknowledge, acknowledgment)).data).toEqual(acknowledged.data);
  expect((await request('reader', 'POST', acknowledge, { operationKey: 'reader-acknowledges-again' })).data.receipt.unchanged).toBe(true);
  expect(await request('denied', 'GET', '/api/activity?kind=required-reading')).toMatchObject({ status: 200, data: { items: [] } });

  // The denied member loses their only grant; the reader retains container access.
  expect((await request('owner', 'POST', '/api/sharing', {
    operationKey: 'reading-share-revoke', id: share.data.value.id, targetKind: 'page', targetId: pageId,
    principalKind: 'group', principalId: group.data.value.id, level: 'view', revoke: true,
  })).status).toBe(200);
  expect((await request('denied', 'POST', acknowledge, { operationKey: 'denied-acknowledges' })).status).toBe(404);
  await scheduledDiscovery(env as AppBindings, dueAt);
  // Share again after the deadline. The withheld reminder must stay withheld.
  expect((await request('owner', 'POST', '/api/sharing', {
    operationKey: 'reading-share-again', targetKind: 'page', targetId: pageId,
    principalKind: 'member', principalId: 'denied', level: 'view',
  })).status).toBe(200);
  await scheduledDiscovery(env as AppBindings, dueAt);
  expect(await inboxEvents('reader')).toMatchObject([{ event: 'required-reading', reading: { id, acknowledged: true } }]);
  expect(await inboxEvents('denied')).toMatchObject([{ event: 'required-reading', reading: { id, acknowledged: false } }]);
  expect((await request('owner', 'GET', report)).data).toEqual({ items: [
    { name: 'denied', acknowledged: false },
    { name: 'reader', acknowledged: true },
  ] });
  const second = await request('owner', 'POST', '/api/required-reading', { ...input, operationKey: 'reading-second-assignment' });
  expect(second.status).toBe(200);
  await scheduledDiscovery(env as AppBindings, second.data.value.dueAt);
  const readerInbox = await request('reader', 'GET', '/api/notifications');
  expect(readerInbox.data.items.filter((item: { event: string; reading?: { id: string } }) =>
    item.event === 'required-reading-reminder' && item.reading?.id === second.data.value.id)).toHaveLength(1);
});
