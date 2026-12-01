import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { inbox, newOutboxLink } from '../../e2e/outbox-auth.mjs';
import { ok } from './two-people-support.mjs';

export async function databaseFormsJourney(state) {
  const { page, context, origin, api } = state;
  const post = (path, data) => ok(context, origin, 'POST', path, { operationKey: randomUUID(), ...data });
  const space = (await post('/api/containers', { name: 'Support intake', visibility: 'private' })).value;
  const db = (await post('/api/databases', { containerId: space.id, title: 'Support requests' })).value;
  const path = `/api/databases/${db.id}`;
  let revision = db.revisionId;
  for (const field of [
    { id: 'request-kind', name: 'Kind', type: 'select', config: { options: ['Bug', 'Idea'] }, position: 0 },
    { id: 'bug-details', name: 'Details', type: 'text', config: {}, position: 1 },
    { id: 'form-processed', name: 'Processed', type: 'checkbox', config: {}, position: 2 },
  ]) {
    revision = (await post(`${path}/fields`, { expectedRevisionId: revision, field })).value.revisionId;
  }
  await post(`${path}/views`, {
    expectedRevisionId: revision,
    view: { id: 'support-intake-view', name: 'Inbox', layout: 'table', filters: [], sorts: [], groups: [], calculations: {}, display: {}, position: 0 },
  });
  const rule = (await post('/api/automation', {
    name: 'Mark response received', scope: 'source', sourceDatabaseId: db.id,
    trigger: { event: 'form-submitted' }, conditions: [], actions: [{ type: 'edit-fields', values: { 'form-processed': true } }],
  })).value;

  const share = (await post('/api/pages', { containerId: space.id, title: 'Partner instructions' })).value;
  const email = 'support-guest@test.invalid';
  const beforeInvite = await inbox(origin);
  await post('/api/invitations', { email, kind: 'guest', pageId: share.pageId, level: 'view' });
  const invitation = new URL(await newOutboxLink(origin, beforeInvite));
  const guest = await context.browser().newContext({ viewport: page.viewportSize() });
  const publicContext = await context.browser().newContext({ viewport: { width: 390, height: 844 } });
  try {
    const accepted = await guest.request.post(origin + '/api/auth/invitation/accept', {
      headers: { origin }, form: { token: invitation.searchParams.get('token') }, maxRedirects: 0,
    });
    assert.equal(accepted.status(), 303);
    assert.equal((await guest.request.get(origin + path)).status(), 404);

    await page.goto(`${origin}/app/databases/${db.id}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Forms', exact: true }).click();
    await page.getByRole('button', { name: 'Create form', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Create database form' });
    await editor.getByLabel('Form title').fill('Send a support request');
    await editor.getByLabel('Who can respond').selectOption('guests');
    await editor.getByLabel('Guest email addresses').fill(email);
    for (const field of ['request-kind', 'bug-details']) {
      await editor.getByLabel('Map a field').selectOption(field);
      await editor.getByRole('button', { name: 'Add question', exact: true }).click();
    }
    const kind = editor.getByRole('group', { name: 'Kind', exact: true });
    await kind.getByLabel('Question label').fill('Request type');
    await kind.getByLabel('Help text').fill('Choose the closest match.');
    await kind.getByLabel('Required answer').check();
    const details = editor.getByRole('group', { name: 'Details', exact: true });
    await details.getByLabel('Question label').fill('What happened?');
    await details.getByLabel('Required answer').check();
    await details.getByLabel('Show when').selectOption('request-kind');
    await details.getByLabel('Answer equals').selectOption('Bug');

    async function publish(dialog) {
      const before = await inbox(origin);
      const wait = () => page.waitForResponse(response => new URL(response.url()).pathname === `${path}/forms` && response.request().method() === 'POST');
      let result = wait();
      await dialog.getByRole('button', { name: 'Publish form', exact: true }).click();
      let response = await result;
      if (response.status() === 403 && (await response.json()).code === 'STEP_UP_REQUIRED') {
        // The hosted confirmation returns to the operator page. A separate
        // tab refreshes this same session while the form editor stays open.
        const confirm = await context.newPage();
        try {
          await confirm.goto(await newOutboxLink(origin, before));
          await confirm.getByRole('button', { name: 'Confirm', exact: true }).click();
          await confirm.waitForURL(url => url.pathname.startsWith('/app'));
        } finally { await confirm.close(); }
        result = wait();
        await dialog.getByRole('button', { name: 'Publish form', exact: true }).click();
        response = await result;
      }
      assert.equal(response.status(), 200, await response.text());
      await expect(dialog).toBeHidden();
      return page.getByRole('link', { name: 'Open form', exact: true }).getAttribute('href');
    }

    const formPath = await publish(editor);
    const link = origin + formPath;
    async function sendResponse(view) {
      const sent = view.waitForResponse(response => response.url() === link && response.request().method() === 'POST');
      await view.getByRole('button', { name: 'Submit response', exact: true }).click();
      const response = await sent;
      assert.equal(response.status(), 303, response.status() === 303 ? undefined : await response.text());
      await expect(view.getByRole('heading', { name: 'Response received' })).toBeVisible();
    }
    const guestPage = await guest.newPage();
    assert.equal((await publicContext.request.get(link)).status(), 404);
    assert.equal((await guestPage.goto(link)).status(), 200);
    await expect(guestPage.getByText('Choose the closest match.')).toBeVisible();
    await expect(guestPage.getByLabel('What happened?')).toBeHidden();
    await guestPage.getByLabel('Request type').selectOption('Bug');
    await expect(guestPage.getByLabel('What happened?')).toBeVisible();
    await expect(guestPage.getByLabel('What happened?')).toHaveAttribute('required', '');
    await guestPage.getByLabel('Record name').fill('Partner login issue');
    await guestPage.getByLabel('What happened?').fill('The guest session timed out.');
    await sendResponse(guestPage);

    await page.getByRole('button', { name: 'Edit form', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit database form' });
    await edit.getByLabel('Who can respond').selectOption('anonymous');
    assert.equal(await publish(edit), formPath);

    const publicPage = await publicContext.newPage();
    assert.equal((await publicPage.goto(link)).status(), 200);
    await publicPage.getByLabel('Record name').fill('Self-service idea');
    await publicPage.getByLabel('Request type').selectOption('Bug');
    await publicPage.getByLabel('What happened?').fill('Previously entered detail');
    await publicPage.getByLabel('Request type').selectOption('Idea');
    await expect(publicPage.getByLabel('What happened?')).toBeHidden();
    const raw = await publicPage.locator('form').evaluate(form => Object.fromEntries(new FormData(form)));
    await sendResponse(publicPage);

    const badAttempt = (overrides, ip) => publicContext.request.post(link, {
      headers: { origin, 'CF-Connecting-IP': ip }, maxRedirects: 0,
      form: { ...raw, submission: randomUUID(), 'record-name': 'Refused response', ...overrides },
    });
    assert.equal((await badAttempt({ website: 'spam' }, '198.51.100.20')).status(), 400);
    for (let attempt = 0; attempt < 10; attempt++) {
      assert.equal((await badAttempt({ website: 'spam' }, '198.51.100.21')).status(), 400);
    }
    assert.equal((await badAttempt({}, '198.51.100.21')).status(), 429);
    await post('/api/sharing/container-settings', {
      id: space.id, expectedRevisionId: space.revisionId, visibility: 'private',
      guestAccess: 'allowed', publicLinkAccess: 'forbidden', anonymousAccess: 'allowed',
    });
    assert.equal((await publicPage.goto(link)).status(), 404);
    assert.equal((await badAttempt({}, '198.51.100.22')).status(), 404);

    await state.runScheduled();
    await state.runScheduled();
    const { records } = await api(`${path}/views/support-intake-view`);
    assert.deepEqual(Object.fromEntries(records.map(record => [record.title, record.values])), {
      'Partner login issue': { 'request-kind': 'Bug', 'bug-details': 'The guest session timed out.', 'form-processed': true },
      'Self-service idea': { 'request-kind': 'Idea', 'bug-details': null, 'form-processed': true },
    });
    const runs = (await api(`/api/automation/${rule.id}/runs`)).items.filter(run => run.state !== 'configuration-changed');
    assert.equal(runs.length, 2);
    assert.deepEqual(runs.map(run => run.state), ['success', 'success']);
    assert.deepEqual(runs.map(run => run.trigger.pageId).sort(), records.map(record => record.pageId).sort());

    const views = page.getByRole('navigation', { name: 'Saved views' });
    await views.getByRole('button', { name: 'Inbox', exact: true }).click();
    const guestRow = page.getByRole('row', { name: /Partner login issue/ });
    await expect(guestRow.getByRole('textbox', { name: 'Details' })).toHaveValue('The guest session timed out.');
    const anonymousRow = page.getByRole('row', { name: /Self-service idea/ });
    await expect(anonymousRow).toContainText('Idea');
    await expect(anonymousRow.getByRole('textbox', { name: 'Details' })).toHaveValue('');
    await views.getByRole('button', { name: 'Automations', exact: true }).click();
    await page.getByRole('button', { name: 'Run log', exact: true }).click();
    const runLog = page.getByRole('heading', { name: 'Run log', exact: true }).locator('..');
    await expect(runLog.getByText(/Trigger: form submitted/)).toHaveCount(2);
    await expect(runLog.getByRole('link', { name: 'Partner login issue', exact: true })).toBeVisible();
    await expect(runLog.getByRole('link', { name: 'Self-service idea', exact: true })).toBeVisible();
  } finally {
    await guest.close();
    await publicContext.close();
  }
}
