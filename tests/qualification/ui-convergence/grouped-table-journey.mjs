import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { call, grant, ok } from './two-people-support.mjs';

export async function groupedTableJourney({ origin }, { alice, bob }) {
  const { page, context } = alice;
  async function mutate(method, route, data) {
    return (await ok(context, origin, method, route, { operationKey: randomUUID(), ...data })).value;
  }
  const space = await mutate('POST', '/api/containers', { name: 'Delivery workspace', visibility: 'private' });
  await mutate('POST', '/api/sharing', {
    targetKind: 'container', targetId: space.id, principalKind: 'member', principalId: bob.id, level: 'view',
  });
  const database = await mutate('POST', '/api/databases', { containerId: space.id, title: 'Delivery work' });
  const base = `/api/databases/${database.id}`;
  const address = `${origin}/app/databases/${database.id}`;
  const owner = (await ok(context, origin, 'GET', '/api/session')).member.id;
  const [status, select, person, checkbox, date, metadata] = [
    { name: 'Stage', type: 'status', config: { options: ['Planned', 'In progress', 'Done', 'Paused'] } },
    { name: 'Workstream', type: 'select', config: { options: ['Internal', 'External'] } },
    { name: 'Assignees', type: 'person', config: {} },
    { name: 'Confirmed', type: 'checkbox', config: {} },
    { name: 'Ship date', type: 'date', config: {} },
    { name: 'Created time', type: 'created-at', config: {} },
  ].map((field, position) => ({ ...field, id: randomUUID(), position }));
  let revision = database.revisionId;
  for (const field of [status, select, person, checkbox, date, metadata]) {
    revision = (await mutate('POST', base + '/fields', { expectedRevisionId: revision, field })).revisionId;
  }
  const viewId = randomUUID();
  await mutate('POST', base + '/views', {
    expectedRevisionId: revision,
    view: {
      id: viewId, name: 'Deliveries', layout: 'table', filters: [], sorts: [], groups: [],
      calculations: { [status.id]: 'filled' }, display: { visibleFieldIds: [status.id] }, position: 0,
    },
  });
  const sharedTitle = 'Prepare delivery';
  const privateTitle = 'Confidential delivery';
  const otherTitle = 'Send delivery';
  const pausedTitle = 'Confidential hold';
  const editable = await mutate('POST', base + '/records', {
    title: sharedTitle,
    values: {
      [status.id]: 'Planned', [select.id]: 'Internal', [person.id]: [owner, bob.id],
      [checkbox.id]: true, [date.id]: '2026-12-08T09:00:00',
    },
  });
  const other = await mutate('POST', base + '/records', {
    title: otherTitle,
    values: {
      [status.id]: 'In progress', [select.id]: 'External', [person.id]: [],
      [checkbox.id]: false, [date.id]: '2026-12-08T15:00:00',
    },
  });
  for (const [title, stage] of [[privateTitle, 'Planned'], [pausedTitle, 'Paused']]) {
    const values = { [status.id]: stage, ...(title === privateTitle ? { [date.id]: '2026-12-07' } : {}) };
    const { pageId } = await mutate('POST', base + '/records', { title, values });
    await grant(context, origin, pageId, owner, 'full');
    const document = await ok(context, origin, 'GET', `/api/pages/${pageId}`);
    await mutate('PUT', `/api/sharing/pages/${pageId}/inheritance`, {
      expectedRevisionId: document.page.revisionId, restricted: true,
    });
    assert.equal((await call(bob.context, origin, 'GET', `/api/pages/${pageId}`)).status, 404);
  }
  await ok(bob.context, origin, 'GET', `/api/pages/${editable.pageId}`);
  await ok(bob.context, origin, 'GET', `/api/pages/${other.pageId}`);

  const group = (screen, name) => screen.getByRole('rowgroup', { name, exact: true });
  const hideEmpty = screen => screen.getByRole('switch', { name: 'Hide empty groups', exact: true });
  const moveButton = (screen, source, title) =>
    group(screen, source).getByRole('button', { name: `Move ${title} to another group`, exact: true });
  async function count(screen, name, expected) {
    await expect(group(screen, name).getByText(`${expected} record${expected === 1 ? '' : 's'}`, { exact: true })).toBeVisible();
  }
  async function groupBy(field) {
    await page.getByRole('button', { name: 'View options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View settings', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'View settings', exact: true });
    const picker = dialog.getByRole('combobox', { name: 'Group by', exact: true });
    await expect(picker.getByRole('option', { name: metadata.name, exact: true })).toHaveCount(0);
    await picker.selectOption(field.id);
    await dialog.getByRole('button', { name: 'Save view', exact: true }).click();
    // The dialog closes after the write and both database and view readbacks.
    await expect(dialog).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText(`Grouped by ${field.name}`, { exact: true })).toBeVisible();
  }
  async function move(source, title, destination, screen = page) {
    await moveButton(screen, source, title).click();
    await screen.getByRole('menuitem', { name: destination, exact: true }).click();
    await expect(group(screen, destination).getByRole('link', { name: title, exact: true })).toBeVisible();
    await expect(group(screen, source).getByRole('link', { name: title, exact: true })).toHaveCount(0);
  }

  await page.goto(address, { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: sharedTitle, exact: true })).toBeVisible();
  await groupBy(status);
  await count(page, 'Planned', 2);
  await count(page, 'In progress', 1);
  await count(page, 'Done', 0);
  await count(page, 'Paused', 1);
  await expect(page.getByRole('button', { name: 'Filled for Stage: 4', exact: true })).toBeVisible();

  await bob.page.goto(address, { waitUntil: 'networkidle' });
  await count(bob.page, 'Planned', 1);
  await count(bob.page, 'In progress', 1);
  await count(bob.page, 'Done', 0);
  await count(bob.page, 'Paused', 0);
  await expect(hideEmpty(bob.page)).toBeDisabled();
  for (const title of [privateTitle, pausedTitle]) {
    await expect(bob.page.getByRole('link', { name: title, exact: true })).toHaveCount(0);
  }
  await expect(bob.page.getByRole('button', { name: /^Move .* to another group$/ })).toHaveCount(0);

  await hideEmpty(page).click();
  await expect(group(page, 'Done')).toHaveCount(0);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(hideEmpty(page)).toBeChecked();
  await count(page, 'Planned', 2);
  await expect(group(page, 'Done')).toHaveCount(0);
  await bob.page.reload({ waitUntil: 'networkidle' });
  await count(bob.page, 'Planned', 1);
  await expect(group(bob.page, 'Paused')).toHaveCount(0);

  await move('Planned', sharedTitle, 'Done');
  await count(page, 'Planned', 1);
  await count(page, 'Done', 1);
  await page.reload({ waitUntil: 'networkidle' });
  await count(page, 'Done', 1);
  await expect(group(page, 'Done').getByRole('link', { name: sharedTitle, exact: true })).toBeVisible();
  await bob.page.reload({ waitUntil: 'networkidle' });
  await count(bob.page, 'Done', 1);
  await count(bob.page, 'In progress', 1);
  await expect(group(bob.page, 'Planned')).toHaveCount(0);
  assert.equal((await ok(bob.context, origin, 'GET', `${base}/records/${editable.pageId}`)).values[status.id], 'Done');

  await grant(context, origin, editable.pageId, bob.id, 'edit');
  await bob.page.reload({ waitUntil: 'networkidle' });
  await expect(hideEmpty(bob.page)).toBeDisabled();
  await expect(moveButton(bob.page, 'In progress', otherTitle)).toHaveCount(0);
  await expect(group(bob.page, 'No value')).toHaveCount(0);
  await move('Done', sharedTitle, 'No value', bob.page);
  await count(bob.page, 'No value', 1);
  await expect(group(bob.page, 'Done')).toHaveCount(0);
  await page.reload({ waitUntil: 'networkidle' });
  await count(page, 'No value', 1);
  assert.equal((await ok(context, origin, 'GET', `${base}/records/${editable.pageId}`)).values[status.id], null);

  await groupBy(select);
  await count(page, 'Internal', 1);
  await count(page, 'External', 1);
  await move('Internal', sharedTitle, 'External');
  await count(page, 'External', 2);
  await groupBy(checkbox);
  await count(page, 'Checked', 1);
  await count(page, 'Unchecked', 1);
  await move('Checked', sharedTitle, 'Unchecked');
  await count(page, 'Unchecked', 2);
  await groupBy(date);
  const morning = '08 Dec 2026, 09:00';
  const afternoon = '08 Dec 2026, 15:00';
  await count(page, '07 Dec 2026', 1);
  await count(page, morning, 1);
  await count(page, afternoon, 1);
  await move(morning, sharedTitle, afternoon);
  await count(page, afternoon, 2);
  assert.equal((await ok(context, origin, 'GET', `${base}/records/${editable.pageId}`)).values[date.id], '2026-12-08T15:00:00');
  await groupBy(person);
  await count(page, 'Alex Owner', 1);
  await count(page, 'Morgan Reader', 1);
  await count(page, 'No value', 3);
  await moveButton(page, 'Alex Owner', sharedTitle).click();
  await expect(page.getByRole('menuitem', { name: 'No value', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Morgan Reader', exact: true }).click();
  await expect(group(page, 'Alex Owner').getByRole('link', { name: sharedTitle, exact: true })).toHaveCount(0);
  assert.deepEqual((await ok(context, origin, 'GET', `${base}/records/${editable.pageId}`)).values[person.id], [bob.id]);
  await move('No value', otherTitle, 'Morgan Reader');
  await count(page, 'Morgan Reader', 2);
  await move('Morgan Reader', sharedTitle, 'No value');
  await count(page, 'Morgan Reader', 1);
  assert.equal((await ok(context, origin, 'GET', `${base}/records/${editable.pageId}`)).values[person.id], null);
}
