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
});
