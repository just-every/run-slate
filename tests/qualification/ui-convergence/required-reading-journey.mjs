import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { signInBrowser } from '../../e2e/outbox-auth.mjs';
import { useActor } from './journey-api.mjs';
import { call, grant, ok, restrictedPage, withSecondPerson } from './two-people-support.mjs';

const title = 'Emergency handover';
const assignmentRoute = '/api/required-reading';
const fixturePeople = [
  { id: 'reading-casey', name: 'Casey Reader', role: 'member' },
  { id: 'reading-jordan', name: 'Jordan Reader', role: 'member' },
  { id: 'reading-quinn', name: 'Quinn Owner', role: 'owner' },
];
const email = id => `${id}@test.invalid`;

async function showReport(page, origin) {
  await page.goto(`${origin}/app/inbox`);
  await page.getByText('Required reading reports', { exact: true }).click();
  return page.getByLabel('Assignment');
}

export async function requiredReadingJourney(state, width) {
  const { page, context, origin } = state;
  await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Field notes', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  const now = new Date().toISOString();
  await state.fixtureSql(fixturePeople.map(({ id, name, role }) => `
    INSERT INTO members(id,workspace_id,email,display_name,initials,role,member_kind,status,is_setup_owner,created_at,updated_at)
    VALUES('${id}','browser-workspace','${email(id)}','${name}','${name[0]}','${role}','member','active',0,'${now}','${now}')
  `));
  const extraContexts = [];
  try {
    const views = [];
    for (const { id } of fixturePeople) {
      const browserContext = await context.browser().newContext({ viewport: page.viewportSize() });
      extraContexts.push(browserContext);
      const view = await browserContext.newPage();
      await signInBrowser(view, origin, email(id));
      await useActor(browserContext, origin);
      views.push({ page: view, context: browserContext });
    }
    const [casey, jordan, quinn] = views;
    await withSecondPerson(state, width, async ({ bob: morgan }) => {
      const { pageId } = await restrictedPage(state, title, ['Call the incident lead before changing shifts.']);
      const group = (await ok(context, origin, 'POST', '/api/groups', {
        operationKey: randomUUID(), name: 'On-call crew', memberIds: [morgan.id, 'reading-casey', 'reading-jordan'],
      })).value;

      await page.goto(`${origin}/app/pages/${pageId}`);
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Assign required reading' }).click();
      const dialog = page.getByRole('dialog', { name: 'Assign required reading' });
      await dialog.getByLabel('Group').selectOption({ label: 'On-call crew' });
      await dialog.getByLabel('Days to acknowledge').fill('1');
      await dialog.getByRole('button', { name: 'Assign reading' }).click();
      await expect(dialog.getByRole('alert')).toContainText('Share this page with the group');
      await grant(context, origin, pageId, group.id, 'view', { principalKind: 'group' });
      const submission = page.waitForResponse(response =>
        new URL(response.url()).pathname === assignmentRoute && response.request().method() === 'POST');
      await dialog.getByRole('button', { name: 'Assign reading' }).click();
      const response = await submission;
      assert.equal(response.status(), 200, await response.text());
      const { id, dueAt } = (await response.json()).value;
      await expect(dialog).toBeHidden();
      const reportRoute = `${assignmentRoute}/${id}`;
      const notice = view => view.locator('.outcome-list li').filter({
        has: view.getByText(/^required reading(?: reminder)?(?: · Unread)?$/),
        hasText: title,
      });
      const reminders = view => notice(view).filter({ hasText: 'required reading reminder' });
      const inbox = view => view.goto(`${origin}/app/inbox`);
      const recipients = [morgan, casey, jordan];

      await state.runScheduled(Date.parse(dueAt) - 1);
      for (const recipient of recipients) {
        await inbox(recipient.page);
        await expect(notice(recipient.page)).toHaveCount(1);
        await expect(reminders(recipient.page)).toHaveCount(0);
      }
      await notice(morgan.page).getByRole('link').click();
      await morgan.page.waitForURL(`**/app/pages/${pageId}`);
      await morgan.page.getByRole('button', { name: 'More', exact: true }).click();
      await expect(morgan.page.getByRole('menuitem', { name: 'Assign required reading' })).toHaveCount(0);
      await inbox(morgan.page);
      for (const recipient of [morgan, casey]) {
        await notice(recipient.page).getByRole('button', { name: 'Acknowledge reading' }).click();
        await expect(notice(recipient.page).getByText('Acknowledged', { exact: true })).toBeVisible();
      }
      assert.equal((await call(morgan.context, origin, 'GET', reportRoute)).status, 404);
      await expect(morgan.page.getByText('Required reading reports', { exact: true })).toHaveCount(0);

      const deadline = Date.parse(dueAt);
      // A restored assignment keeps its roster and notices, with reminders paused.
      await state.fixtureSql([`UPDATE required_reading_assignments SET reminders_paused=1 WHERE id='${id}'`]);
      await state.runScheduled(deadline);
      await inbox(jordan.page);
      await expect(reminders(jordan.page)).toHaveCount(0);
      assert.equal((await call(morgan.context, origin, 'POST', `${reportRoute}/resume-reminders`, { operationKey: randomUUID() })).status, 403);
      assert.equal((await call(quinn.context, origin, 'POST', `${reportRoute}/resume-reminders`, { operationKey: randomUUID() })).status, 404);
      const assignmentPicker = await showReport(page, origin);
      await assignmentPicker.selectOption(id);
      await expect(page.getByText(/Pending reminders are paused after restore/)).toBeVisible();
      await page.getByRole('button', { name: 'Resume pending reminders' }).click();
      await expect(page.getByRole('button', { name: 'Resume pending reminders' })).toHaveCount(0);
      await state.runScheduled(deadline);
      await state.runScheduled(deadline + 60_000);
      for (const recipient of [morgan, casey]) {
        await inbox(recipient.page);
        await expect(notice(recipient.page)).toHaveCount(1);
        await expect(notice(recipient.page).getByText('Acknowledged', { exact: true })).toBeVisible();
      }
      await inbox(jordan.page);
      await expect(notice(jordan.page)).toHaveCount(2);
      await expect(reminders(jordan.page)).toHaveCount(1);
      await expect(reminders(jordan.page).getByRole('button', { name: 'Acknowledge reading' })).toBeVisible();

      const expected = { items: [
        { name: 'Casey Reader', acknowledged: true },
        { name: 'Jordan Reader', acknowledged: false },
        { name: 'Morgan Reader', acknowledged: true },
      ] };
      for (const [owner, label] of [[{ page, context }, title], [quinn, 'Restricted page']]) {
        const picker = await showReport(owner.page, origin);
        await expect(picker.getByRole('option', { name: new RegExp(`^${label} · On-call crew`) })).toHaveCount(1);
        await picker.selectOption(id);
        const table = owner.page.getByRole('table', { name: 'Acknowledgment status' });
        await expect(table.getByRole('columnheader')).toHaveText(['Member', 'Status']);
        await expect(table.getByRole('row').nth(1).getByRole('cell')).toHaveText(['Casey Reader', 'Acknowledged']);
        await expect(table.getByRole('row').nth(2).getByRole('cell')).toHaveText(['Jordan Reader', 'Pending']);
        await expect(table.getByRole('row').nth(3).getByRole('cell')).toHaveText(['Morgan Reader', 'Acknowledged']);
        assert.deepEqual(await ok(owner.context, origin, 'GET', reportRoute), expected);
      }
    });
  } finally {
    await Promise.all(extraContexts.map(browserContext => browserContext.close()));
  }
}
