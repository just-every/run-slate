import { env } from 'cloudflare:test';
import { expect, test, vi } from 'vitest';
import worker from '../../../src/server';
import { createApi } from '../../../src/core/app/hono';
import type { AppBindings } from '../../../src/core/app/types';
import { deliverKnowledgeDigest } from '../../../src/core/features/notifications/knowledge-digest-job';
import { knowledgeDigestConsumer, knowledgeDigestEvent, type KnowledgeDigestItem } from '../../../src/core/features/notifications/knowledge-digest-types';
import { apiJson, exportNativeArchive, makeWorkspace, resetNative, runRestoreThroughApi, stageRestoreThroughApi } from '../../flagship/release-clauses/portability/support';
import { reviewFixture } from '../review/fixture';
import { seedContainer, seedContainerGrant, seedMember, seedPage, seedWorkspace, sessionFor } from '../setup/fixtures';

test('Weekly knowledge digest gives each owner readable actions once across cron retries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.parse('2026-09-14T12:00:00.000Z');
  const day = 86_400_000;
  vi.setSystemTime(start);
  try {
    const { sql, cookies, at, page, verify } = await reviewFixture();
    const bindings: AppBindings = { ...env, SLATE_PROFILE: undefined };
    const app = createApi();
    const request = (actor: string, method: string, path: string, body?: object) =>
      app.request(`http://localhost:8787/api${path}`, {
        method, headers: { cookie: cookies[actor]!, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      }, bindings);
    const api = async (actor: string, method: string, path: string, body?: object) => {
      const response = await request(actor, method, path, body), text = await response.text();
      expect(response.status, `${actor}: ${method} ${path}: ${text}`).toBe(200);
      return JSON.parse(text);
    };
    const digests = async (actor: string) => {
      const inbox = await api(actor, 'GET', '/notifications?audience=direct');
      return inbox.items.filter((item: { event: string }) => item.event === 'knowledge-maintenance-digest') as
        { id: string; readAt: string | null; detail: { knowledgeDigest: KnowledgeDigestItem[] } }[];
    };
    const tick = () => worker.scheduled!({ scheduledTime: Date.now(), cron: '* * * * *' } as ScheduledController, bindings);

    // Finish the initial quiet week. A later tick in this week must not run another sweep.
    await tick();
    await page('lapsed', { title: 'Escalation guide' });
    await page('open-flag', { title: 'Checkout guide' });
    await page('dismissed-flag', { title: 'Previously reviewed flag' });
    await page('unowned', { title: 'Support handover' });
    await page('dormant', { title: 'Former workflow' });
    await page('opened', { title: 'Recently opened' });
    await page('too-young', { title: 'Not 180 days old' });
    await page('restricted', { title: 'Confidential budget', restricted: true });
    await page('will-hide', { title: 'Published pricing', restricted: true });
    await page('draft', { title: 'Private draft', lifecycle: 'draft' });
    for (const id of ['lapsed', 'dormant', 'opened', 'too-young', 'restricted', 'draft']) {
      await sql("UPDATE pages SET owner_member_id='owner' WHERE id=?", id);
    }
    await sql("UPDATE pages SET owner_member_id='reader' WHERE id IN ('open-flag','dismissed-flag','will-hide')");
    await sql("UPDATE pages SET owner_member_id='removed' WHERE id='unowned'");
    await sql("UPDATE pages SET created_at=? WHERE id IN ('dormant','opened','restricted','will-hide','draft')", at(-173));
    await sql("UPDATE pages SET created_at=? WHERE id='too-young'", at(-172));
    await verify('lapsed', { expiresAt: at(6) });
    await verify('open-flag', { verifier: 'reader' });
    await verify('dismissed-flag', { verifier: 'reader' });
    await sql("INSERT INTO page_grants(id,page_id,principal_kind,principal_id,level,created_at,updated_at) VALUES('pricing-grant','will-hide','member','reader','view',?,?)", at(0), at(0));
    await sql("UPDATE pages SET title='Unpublished pricing',working_revision_id='later-pricing',lifecycle='live-with-unpublished-changes' WHERE id='will-hide'");
    await api('owner', 'POST', '/analytics/views', { operationKey: 'record-recent-view', pageId: 'opened' });
    await api('owner', 'PUT', '/status/rules/container/c', {
      operationKey: 'enable-flag-rule', kind: 'unviewed', action: 'flag', days: 5, enabled: true,
    });
    await sql(`INSERT INTO verification_rule_flags (rule_id,page_id,flagged_at,dismissed_at,dismissed_by_member_id)
      SELECT id,'dismissed-flag',?,?,'reader' FROM verification_rules WHERE container_id='c' AND kind='unviewed'`, at(0), at(0));

    const other = await seedWorkspace({ name: 'Other company' });
    await sql('UPDATE workspaces SET created_at=? WHERE id=?', new Date(start + 1).toISOString(), other.workspaceId);
    const { memberId } = await seedMember(other.workspaceId, { role: 'owner', email: 'owner@other.test', displayName: 'Other Owner' });
    cookies.other = await sessionFor(memberId);
    const { containerId } = await seedContainer(other.workspaceId, { ownerMemberId: memberId, visibility: 'private' });
    await seedContainerGrant(containerId, { principalKind: 'member', principalId: memberId, level: 'full' });
    const otherPage = await seedPage(containerId, { authorMemberId: memberId, title: 'Other company plans' });
    await sql("UPDATE pages SET created_at=? WHERE id=?", at(-173), otherPage.pageId);

    await tick();
    for (const actor of ['owner', 'reader']) expect(await digests(actor)).toEqual([]);

    vi.setSystemTime(start + 7 * day);
    await Promise.all([tick(), tick()]);
    const [owner, reader] = await Promise.all([digests('owner'), digests('reader')]);
    expect([owner.length, reader.length]).toEqual([1, 1]);
    expect(owner[0]!.detail.knowledgeDigest).toEqual([
      { action: 'archive', pageId: 'dormant', title: 'Former workflow', href: '/app/pages/dormant?action=archive' },
      { action: 're-verify', pageId: 'lapsed', title: 'Escalation guide', href: '/app/pages/lapsed?detail=status' },
      { action: 'reassign', pageId: 'unowned', title: 'Support handover', href: '/app/pages/unowned?detail=details' },
    ]);
    expect(reader[0]!.detail.knowledgeDigest).toEqual([
      { action: 'archive', pageId: 'will-hide', title: 'Published pricing', href: '/app/pages/will-hide?action=archive' },
      { action: 'review-flag', pageId: 'open-flag', title: 'Checkout guide', href: '/app/pages/open-flag?detail=status' },
    ]);
    // Native sessions serve the installation's first workspace. A second workspace's
    // stored notice stays scoped to its own recipient and cannot be opened here.
    expect((await request('other', 'GET', '/notifications')).status).toBe(401);
    const foreign = () => env.DB.prepare("SELECT recipient_member_id,detail_json FROM notifications WHERE workspace_id=? AND event='knowledge-maintenance-digest'")
      .bind(other.workspaceId).all<{ recipient_member_id: string; detail_json: string }>();
    const outsider = (await foreign()).results;
    expect(outsider).toEqual([
      { recipient_member_id: memberId, detail_json: JSON.stringify({ knowledgeDigest: [
        { pageId: otherPage.pageId, action: 'archive' }, { pageId: otherPage.pageId, action: 'reassign' },
      ] }) },
    ]);
    expect(await digests('denied')).toEqual([]);
    const read = { operationKey: 'mark-digest-read', action: 'read', id: owner[0]!.id };
    expect((await request('reader', 'POST', '/notifications/actions', read)).status).toBe(404);
    await api('owner', 'POST', '/notifications/actions', read);

    // Follow two digest items through Slate's human verification and ownership doors.
    const doc = await api('owner', 'GET', '/pages/lapsed');
    const attestation = {
      operationKey: 'renew-digest-verification', expectedRevisionId: doc.page.revisionId,
      attestRevisionId: doc.workingRevisionId, statusKey: 'verified', expiresInDays: 30,
    };
    expect((await request('owner', 'POST', '/status/page/lapsed', attestation)).status).toBe(409);
    await api('owner', 'POST', '/pages/lapsed/open', { operationKey: 'open-digest-revision', revisionId: doc.workingRevisionId });
    const renewed = await api('owner', 'POST', '/status/page/lapsed', attestation);
    expect(await api('owner', 'POST', '/status/page/lapsed', attestation)).toMatchObject({ value: renewed.value });
    expect((await api('owner', 'GET', '/status/page/lapsed')).verification.state).toBe('current');
    const reassignment = { operationKey: 'reassign-digest-page', expectedRevisionId: 'op-unowned', properties: { ownerMemberId: 'reader' } };
    const assigned = await api('owner', 'PATCH', '/pages/unowned', reassignment);
    expect(await api('owner', 'PATCH', '/pages/unowned', reassignment)).toMatchObject({ value: assigned.value });
    expect((await api('owner', 'GET', '/pages/unowned/details')).owner.id).toBe('reader');

    // Re-check access against the retained digest, then retry the scheduler on another day in the same week.
    await sql("UPDATE page_grants SET revoked_at=? WHERE id='pricing-grant'", at(7));
    vi.setSystemTime(start + 8 * day);
    await tick();
    expect(await digests('reader')).toEqual([{ ...reader[0], detail: { knowledgeDigest: [reader[0]!.detail.knowledgeDigest[1]] } }]);
    expect(await digests('owner')).toEqual([{ ...owner[0], readAt: at(7) }]);
    expect((await foreign()).results).toEqual(outsider);
    await sql("UPDATE pages SET lifecycle='draft',published_revision_id=NULL,title='Private workflow' WHERE id='dormant'");
    expect((await digests('owner'))[0]!.detail.knowledgeDigest).toEqual(owner[0]!.detail.knowledgeDigest.slice(1));
  } finally {
    vi.useRealTimers();
  }
});

test('Workspace restore replaces an empty installation digest cursor and preserves the archived digest', async () => {
  await resetNative();
  const source = await makeWorkspace({ withReader: false });
  const cookie = await sessionFor(source.ownerId);
  const created = await apiJson('/api/pages', cookie, 'core-wiki', 'POST', {
    containerId: source.containerId, title: 'Needs an owner',
    properties: { ownerMemberId: null }, operationKey: 'create-unowned-portable-page',
  });
  expect(created.status, await created.clone().text()).toBe(200);
  const { value: { pageId } } = await created.json() as { value: { pageId: string } };
  const now = new Date().toISOString();
  const later = new Date(Date.parse(now) + 7 * 86_400_000).toISOString();
  await deliverKnowledgeDigest(env.DB, now);
  const archive = await exportNativeArchive(source);
  const notices = archive.manifest.tables.notifications!.filter(row => row.event === knowledgeDigestEvent);
  const [notice] = notices;
  expect(notices).toHaveLength(1);
  expect(JSON.parse(String(notice!.detail_json))).toEqual({ knowledgeDigest: [{ pageId, action: 'reassign' }] });
  const [cursor] = archive.manifest.tables.core_event_cursors!;
  expect(cursor).toMatchObject({ consumer: knowledgeDigestConsumer, sequence: expect.any(Number) });

  await resetNative();
  const target = await makeWorkspace({ email: source.ownerEmail, withReader: false, withContainer: false });
  await deliverKnowledgeDigest(env.DB, later);
  const storedCursor = () => env.DB.prepare('SELECT * FROM core_event_cursors WHERE consumer=?').bind(knowledgeDigestConsumer).first();
  expect((await storedCursor())?.sequence).toBe(Number(cursor!.sequence) + 7 * 86_400_000);
  await env.DB.prepare("INSERT INTO core_event_cursors VALUES('unrelated-consumer',1)").run();
  const blocked = await stageRestoreThroughApi(target, archive.bytes, 'core-wiki');
  expect(blocked.response.status).toBe(409);
  expect(blocked.body).toHaveProperty('code', 'RESTORE_NOT_EMPTY');
  await env.DB.prepare("DELETE FROM core_event_cursors WHERE consumer='unrelated-consumer'").run();
  const staged = await stageRestoreThroughApi(target, archive.bytes, 'core-wiki');
  expect(staged.response.status, JSON.stringify(staged.body)).toBe(202);
  const restored = await runRestoreThroughApi(staged.cookie, staged.body.id, 'core-wiki');
  expect(restored.body.state, JSON.stringify(restored.body)).toBe('completed');
  expect(await storedCursor()).toEqual(cursor);
  await deliverKnowledgeDigest(env.DB, now);
  const stored = await env.DB.prepare('SELECT * FROM notifications WHERE event=?').bind(knowledgeDigestEvent).all();
  expect(stored.results).toEqual(notices);
  const inbox = await apiJson('/api/notifications', await sessionFor(source.ownerId), 'core-wiki');
  expect(inbox.status).toBe(200);
  expect(await inbox.json()).toMatchObject({ items: [{
    id: notice!.id, event: knowledgeDigestEvent, detail: { knowledgeDigest: [{
      pageId, action: 'reassign', title: 'Needs an owner', href: `/app/pages/${pageId}?detail=details`,
    }] },
  }] });
});
