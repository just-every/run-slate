import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { inbox as mailbox, newOutboxLink, signInWithOutbox } from '../../e2e/outbox-auth.mjs';
import { registerActor, useActor } from './journey-api.mjs';
import { call, grant, ok, restrictedPage } from './two-people-support.mjs';

export async function shareMessageJourney(state, { alice, bob }) {
  const { origin, context, page } = state;
  const pending = (await state.api('/api/members')).items.find(member =>
    member.id !== 'browser-owner' && member.id !== 'browser-reader' && member.role === 'member');
  assert.ok(pending, 'First run admitted another workspace member.');
  const later = await context.browser().newContext();
  try {
    const session = await signInWithOutbox(origin, pending.email);
    registerActor(origin, session.cookie, pending.id);
    await later.addCookies([{ name: 'slate_session', value: session.cookie.split('=')[1], url: origin }]);
    await useActor(later, origin);
    const laterPage = await later.newPage();

    const title = 'Read the handover';
    const body = 'A private paragraph the inbox should never quote.';
    const note = 'Please check section <handover>.\nThanks!';
    const { pageId } = await restrictedPage(state, title, [body]);
    const pageRoute = `/app/pages/${pageId}`;
    const sendRoute = `/api/sharing/pages/${pageId}/send`;
    const readNotices = async browser =>
      (await ok(browser, origin, 'GET', '/api/notifications')).items.filter(item => item.pageId === pageId);
    await grant(context, origin, pageId, bob.id, 'view');
    const [existingGrantNotice] = await readNotices(bob.context);
    assert.equal(existingGrantNotice.event, 'access-granted');
    await ok(bob.context, origin, 'POST', '/api/notifications/actions', { operationKey: crypto.randomUUID(), action: 'read', id: existingGrantNotice.id });
    await ok(bob.context, origin, 'POST', '/api/notifications/actions', { operationKey: crypto.randomUUID(), action: 'archive-read' });
    assert.deepEqual(await readNotices(bob.context), []);
    assert.equal((await call(later, origin, 'GET', `/api/pages/${pageId}`)).status, 404);

    await page.goto(origin + pageRoute, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Share to inbox', exact: true });
    const picker = panel.getByRole('combobox', { name: 'Add an inbox recipient' });
    await picker.selectOption(`member:${bob.id}`);
    await picker.selectOption(`member:${pending.id}`);
    await panel.getByLabel('Message (optional)').fill(note);

    const sends = [];
    const matchesSend = url => url.pathname === sendRoute;
    const loseFirstResponse = async route => {
      sends.push(route.request().postDataJSON());
      if (sends.length === 1) {
        const response = await route.fetch({ maxRetries: 0 });
        assert.equal(response.status(), 200, await response.text());
        await route.abort('failed');
      } else {
        await route.continue();
      }
    };
    await page.route(matchesSend, loseFirstResponse);
    try {
      await panel.getByRole('button', { name: 'Send to inbox' }).click();
      await expect(panel.getByRole('alert')).toContainText('Current server state is unconfirmed');
      await panel.getByRole('button', { name: 'Send to inbox' }).click();
      await expect(panel.getByRole('status')).toHaveText('Shared to 1 inbox.');
      assert.equal(sends.length, 2);
      assert.deepEqual(sends[0], sends[1], 'A browser retry reuses the same committed operation.');
    } finally {
      await page.unroute(matchesSend, loseFirstResponse);
    }

    const openInbox = browserPage => browserPage.goto(origin + '/app/inbox', { waitUntil: 'networkidle' });
    const notice = browserPage => browserPage.getByRole('link').filter({ hasText: note.split('\n')[0] });
    const assertNotice = async (browser, browserPage) => {
      await openInbox(browserPage);
      await expect(notice(browserPage)).toHaveCount(1);
      await expect(notice(browserPage)).toHaveAttribute('href', pageRoute);
      await expect(notice(browserPage)).toContainText(title);
      await expect(notice(browserPage)).toContainText(`${alice.name} shared this page with you`);
      await expect(notice(browserPage)).not.toContainText(body);
      const shares = await readNotices(browser);
      assert.deepEqual(shares.map(item => item.event), ['page-shared']);
      assert.deepEqual(shares[0].detail, { shareNote: note });
    };
    await assertNotice(bob.context, bob.page);
    await openInbox(laterPage);
    await expect(notice(laterPage)).toHaveCount(0);
    assert.deepEqual(await readNotices(later), []);
    assert.equal((await call(later, origin, 'GET', `/api/pages/${pageId}`)).status, 404);

    const grantResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/sharing'
      && response.request().method() === 'POST');
    await panel.getByRole('button', { name: `Grant access to ${pending.displayName} and send`, exact: true }).click();
    const grantResult = await grantResponse;
    assert.equal(grantResult.status(), 200, await grantResult.text());
    await expect(panel.getByRole('status')).toHaveText('Shared to 2 inboxes.');
    assert.equal((await ok(later, origin, 'GET', `/api/pages/${pageId}`)).page.title, title);
    await assertNotice(later, laterPage);
    assert.equal((await readNotices(later)).length, 1, 'Grant with a message produces only one notice.');

    const replay = await ok(context, origin, 'POST', '/api/sharing', grantResult.request().postDataJSON());
    assert.deepEqual(replay, await grantResult.json());
    await assertNotice(bob.context, bob.page);
    await assertNotice(later, laterPage);

    await notice(laterPage).click();
    await expect(laterPage).toHaveURL(origin + pageRoute);
    await expect(laterPage.getByText(body, { exact: true })).toBeVisible();

    const senderActivity = await ok(context, origin, 'GET', '/api/activity?action=sharing.send');
    assert.deepEqual(senderActivity.items.map(item => item.shareNote), [note]);
    const address = 'handover-guest@test.invalid';
    const guestNote = 'Please read the handover before our call.';
    const mailBefore = await mailbox(origin);
    const otherAddress = 'another-guest@test.invalid';
    await panel.getByLabel('Recipient email addresses (optional)').fill(`${address}, ${otherAddress}`);
    await panel.getByLabel('Message (optional)').fill(guestNote);
    await panel.getByRole('button', { name: 'Send to inbox' }).click();
    const invite = panel.getByRole('button', { name: `Invite ${address} as a guest`, exact: true });
    await expect(invite).toBeVisible();
    await expect(panel.getByRole('button', { name: `Invite ${otherAddress} as a guest`, exact: true })).toBeVisible();
    assert.equal((await mailbox(origin)).length, mailBefore.length, 'A proposed invitation sends no mail.');
    await invite.click();
    await expect(panel.getByText(`Invited ${address}. The message will arrive after they accept.`)).toBeVisible();
    const invitationLink = await newOutboxLink(origin, mailBefore);
    assert.ok(!(await mailbox(origin)).at(-1).text.includes(guestNote), 'Invitation mail contains no private share message.');

    const guest = await context.browser().newContext();
    try {
      const guestPage = await guest.newPage();
      await guestPage.goto(invitationLink);
      await expect(guestPage.getByText(guestNote, { exact: true })).toHaveCount(0);
      await Promise.all([
        guestPage.waitForURL(url => url.pathname.startsWith('/app')),
        guestPage.getByRole('button', { name: 'Accept invitation', exact: true }).click(),
      ]);
      await openInbox(guestPage);
      const guestNotice = guestPage.getByRole('link').filter({ hasText: guestNote });
      await expect(guestNotice).toHaveCount(1);
      await expect(guestNotice).toContainText(`${alice.name} shared this page with you`);
      await expect(guestNotice).toHaveAttribute('href', pageRoute);
      assert.equal((await readNotices(guest)).length, 1);
    } finally {
      await guest.close();
    }

  } finally {
    await later.close();
  }
}
