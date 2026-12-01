import { env } from 'cloudflare:test';
import { beforeEach, expect, test } from 'vitest';
import { limits } from '../../../seed.json';
import { resetDeployment } from '../../e2e/setup/reset-deployment';
import { followingFixture } from './following-support';

beforeEach(resetDeployment);

test('SHARE-009 — group and address shares deduplicate and respect current page access', async () => {
  const { owner, editor, commenter, workspaceId, key, create, ok, request, inbox } = await followingFixture({ defaultProfile: true });
  const { value: { pageId } } = await create('Share recipient boundary');
  const group = (await ok(owner, 'POST', '/api/groups', {
    operationKey: key(), name: 'Release readers', memberIds: [editor, commenter],
  })).value.id;
  await ok(owner, 'POST', '/api/sharing', {
    operationKey: key(), targetKind: 'page', targetId: pageId, principalKind: 'member', principalId: owner, level: 'full',
  });
  const page = await ok(owner, 'GET', `/api/pages/${pageId}`);
  await ok(owner, 'PUT', `/api/sharing/pages/${pageId}/inheritance`, {
    operationKey: key(), expectedRevisionId: page.page.revisionId, restricted: true,
  });
  const grant = { operationKey: key(), targetKind: 'page', targetId: pageId, principalKind: 'member', principalId: editor, level: 'view' };
  const { value: { id: grantId } } = await ok(owner, 'POST', '/api/sharing', grant);
  const note = 'Review <draft> before the meeting.';
  const sendRoute = `/api/sharing/pages/${pageId}/send`;
  const input = {
    operationKey: key(),
    recipients: [
      { kind: 'group', id: group },
      { kind: 'member', id: editor },
      { kind: 'email', email: `EDITOR-${workspaceId}@EXAMPLE.TEST` },
    ],
    note,
  };

  expect((await request(editor, 'POST', sendRoute, input)).status).toBe(404);
  expect((await request(owner, 'POST', sendRoute, { ...input, note: 'a'.repeat(limits.shareNoteCharacters + 1) })).status).toBe(400);
  expect((await request(owner, 'POST', sendRoute, { ...input, recipients: [{ kind: 'member', id: 'unavailable' }] })).status).toBe(400);
  const result = await ok(owner, 'POST', sendRoute, input);
  expect(result.value).toEqual({ sent: 1, needsAccess: [{ id: commenter, displayName: 'commenter' }], needsInvitation: [] });
  expect(await ok(owner, 'POST', sendRoute, input)).toEqual(result);
  expect((await inbox(editor)).filter(item => item.event === 'page-shared')).toMatchObject([
    { pageId, sender: 'owner', title: 'Share recipient boundary', detail: { shareNote: note }, href: `/app/pages/${pageId}` },
  ]);
  expect((await inbox(commenter)).filter(item => item.pageId === pageId)).toEqual([]);
  expect((await ok(owner, 'GET', '/api/activity?action=sharing.send')).items).toMatchObject([{ shareNote: note }]);
  expect((await ok(editor, 'GET', '/api/activity?action=sharing.send')).items[0]).not.toHaveProperty('shareNote');

  const offer = { ...grant, principalId: commenter, operationKey: key(), shareOperationKey: input.operationKey };
  expect((await request(owner, 'POST', '/api/sharing', { ...offer, principalId: editor })).status).toBe(400);
  const confirmed = await ok(owner, 'POST', '/api/sharing', offer);
  expect(await ok(owner, 'POST', '/api/sharing', offer)).toEqual(confirmed);
  expect((await inbox(commenter)).filter(item => item.pageId === pageId)).toMatchObject([{ event: 'page-shared' }]);

  await ok(owner, 'POST', '/api/sharing', { ...grant, id: grantId, operationKey: key(), revoke: true });
  expect((await inbox(editor)).filter(item => item.pageId === pageId)).toEqual([]);
  expect((await ok(owner, 'GET', '/api/pages/' + pageId)).page.title).toBe('Share recipient boundary');

  const extraIds = Array.from({ length: limits.shareRecipientLimit + 1 }, () => crypto.randomUUID());
  await env.DB.prepare(`INSERT INTO members (id,workspace_id,email,display_name,initials,role,member_kind,status,created_at,updated_at)
    SELECT value,?,value||'@example.test','Additional reader','AR','member','member','active',?,? FROM json_each(?)`)
    .bind(workspaceId, new Date().toISOString(), new Date().toISOString(), JSON.stringify(extraIds)).run();
  const largeGroup = (await ok(owner, 'POST', '/api/groups', { operationKey: key(), name: 'Large audience', memberIds: extraIds })).value.id;
  const overLimit = await request(owner, 'POST', sendRoute, {
    ...input, operationKey: key(), recipients: [{ kind: 'group', id: largeGroup }],
  });
  expect(overLimit).toMatchObject({ status: 400, body: { code: 'SHARE_RECIPIENT_LIMIT' } });
  expect((await ok(owner, 'GET', '/api/activity?action=sharing.send')).items).toHaveLength(1);
});


test('SHARE-009 — explicit draft shares deliver after access without notifying watchers', async () => {
  const { owner, editor, commenter, containerId, workspaceId, key, create, ok, request, inbox, watchContainer } =
    await followingFixture({ defaultProfile: true });
  await watchContainer(commenter, containerId, true);
  await env.DB.prepare('INSERT INTO workspace_policies VALUES(?,?,?)')
    .bind(workspaceId, JSON.stringify({ 'page.lifecycle.v1': 'draft-then-publish' }), new Date().toISOString()).run();
  const { value: { pageId } } = await create('Draft handover');
  const grant = { targetKind: 'page', targetId: pageId, principalKind: 'member', level: 'view' };
  await ok(owner, 'POST', '/api/sharing', { ...grant, operationKey: key(), principalId: editor });

  const sendPath = `/api/sharing/pages/${pageId}/send`;
  const share = {
    operationKey: key(),
    recipients: [{ kind: 'member', id: editor }, { kind: 'member', id: commenter }],
    note: 'Please review the draft.',
  };
  const notices = async (actor: string) => (await inbox(actor)).filter(notice => notice.pageId === pageId);
  expect(await notices(commenter)).toEqual([]);
  const result = await ok(owner, 'POST', sendPath, share);
  expect(result.value).toEqual({ sent: 1, needsAccess: [{ id: commenter, displayName: 'commenter' }], needsInvitation: [] });
  expect(await ok(owner, 'POST', sendPath, share)).toEqual(result);
  expect((await notices(editor)).filter(notice => notice.event === 'page-shared')).toMatchObject([
    { title: 'Draft handover', sender: 'owner', detail: { shareNote: share.note } },
  ]);
  expect((await request(commenter, 'GET', `/api/pages/${pageId}`)).status).toBe(404);
  expect(await notices(commenter)).toEqual([]);

  const confirm = { ...grant, operationKey: key(), principalId: commenter, shareOperationKey: share.operationKey };
  const receipt = await ok(owner, 'POST', '/api/sharing', confirm);
  expect(await ok(owner, 'POST', '/api/sharing', confirm)).toEqual(receipt);
  expect(await notices(commenter)).toMatchObject([
    { event: 'page-shared', title: 'Draft handover', detail: { shareNote: share.note } },
  ]);

  await ok(owner, 'GET', '/api/members/current');
  const personal = (await ok(owner, 'GET', '/api/containers')).items.find((item: { visibility: string }) => item.visibility === 'personal');
  const privatePage = (await create('Personal draft', owner, { containerId: personal.id })).value.pageId;
  const refused = await request(owner, 'POST', `/api/sharing/pages/${privatePage}/send`, { ...share, operationKey: key() });
  expect(refused).toMatchObject({ status: 403, body: { code: 'PERSONAL_PRIVATE' } });
});
