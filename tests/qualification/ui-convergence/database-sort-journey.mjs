import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { api as journeyApi } from './journey-api.mjs';

export async function databaseSortJourney({ page, context, origin }) {
  async function create(route, data) {
    const { status, body } = await journeyApi(context, origin, 'POST', route, {
      operationKey: randomUUID(), ...data,
    });
    assert.ok(status >= 200 && status < 300, `${route} returned ${status}: ${JSON.stringify(body)}`);
    return body.value;
  }

  const { containerId } = await create('/api/workspace/first-run', {
    workspaceName: 'Field operations', containerName: 'Operations', pageTitle: 'Welcome',
  });
  const database = await create('/api/databases', { containerId, title: 'Dispatch queue' });
  const path = `/api/databases/${database.id}`;
  const state = { id: randomUUID(), name: 'State', type: 'text', config: {}, position: 0 };
  const rank = { id: randomUUID(), name: 'Rank', type: 'number', config: {}, position: 1 };
  const urgent = { id: randomUUID(), name: 'Urgent', type: 'checkbox', config: {}, position: 2 };
  const date = { id: randomUUID(), name: 'Dispatch date', type: 'date', config: {}, position: 3 };
  let revision = database.revisionId;
  for (const field of [state, rank, urgent, date]) {
    revision = (await create(path + '/fields', { expectedRevisionId: revision, field })).revisionId;
  }
  const view = {
    id: randomUUID(), name: 'Dispatch', layout: 'table', position: 0,
    filters: [], sorts: [], groups: [{ field: urgent.id }, { field: date.id, hideEmpty: true }],
    calculations: { [rank.id]: 'sum' }, display: { dateField: date.id },
  };
  await create(path + '/views', { expectedRevisionId: revision, view });
  const created = [];
  for (const [title, priority, status] of [
    ['Alpha', 1, 'Ready'], ['Bravo', 2, 'Ready'], ['Zulu', 1, 'Ready'], ['Hidden', 0, 'Hold'],
  ]) {
    const { pageId } = await create(path + '/records', { title, values: { [rank.id]: priority, [state.id]: status } });
    created.push({ pageId, title });
  }
  await page.goto(`${origin}/app/databases/${database.id}`, { waitUntil: 'networkidle' });

  const rows = page.getByRole('table').getByRole('link');
  const defaultOrder = created.sort((a, b) => a.pageId.localeCompare(b.pageId)).map(record => record.title);
  // Use the opposite of the fallback order for the two records sharing Rank 1.
  const descending = defaultOrder.indexOf('Alpha') < defaultOrder.indexOf('Zulu');
  const nameDirection = descending ? 'desc' : 'asc';
  const nameCriterion = descending ? 'Name descending' : 'Name ascending';
  const rankDirection = descending ? 'asc' : 'desc';
  const rankCriterion = descending ? 'Rank ascending' : 'Rank descending';
  const rankSort = { field: rank.id, direction: rankDirection };
  const nameSort = { field: '$title', direction: nameDirection };
  const filter = { field: state.id, op: 'eq', value: 'Ready' };
  const criteria = page.getByRole('region', { name: 'Applied view criteria' });
  const dialog = page.getByRole('dialog', { name: 'View settings', exact: true });
  const sort = index => dialog.getByRole('group', { name: `Sort ${index}`, exact: true });
  const add = dialog.getByRole('button', { name: 'Add sort', exact: true });
  async function editView() {
    await page.getByRole('button', { name: 'View options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View settings', exact: true }).click();
    await expect(dialog).toBeVisible();
  }
  async function saveView() {
    await dialog.getByRole('button', { name: 'Save view', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  async function expectSavedCriteria(filters, sorts) {
    const { status, body } = await journeyApi(context, origin, 'GET', path + '/views/' + view.id);
    assert.equal(status, 200);
    const { revisionId, ...savedView } = body.view;
    assert.deepEqual(savedView, { ...view, filters, sorts });
  }
  async function clearCriteria() {
    await criteria.getByRole('button', { name: 'Clear filters and sorts', exact: true }).click();
    await expect(criteria).toHaveCount(0);
    await expect(rows).toHaveText(defaultOrder);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(rows).toHaveText(defaultOrder);
    await expect(criteria).toHaveCount(0);
    await expectSavedCriteria([], []);
  }

  await expect(rows).toHaveText(defaultOrder);
  await editView();
  await add.click();
  await sort(1).getByLabel('Direction').selectOption(nameDirection);
  await add.click();
  await sort(2).getByLabel('Field').selectOption(rank.id);
  await sort(2).getByLabel('Direction').selectOption(rankDirection);
  await add.click();
  await sort(3).getByRole('button', { name: 'Remove sort' }).click();
  await expect(sort(3)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add condition', exact: true }).click();
  await dialog.getByRole('group', { name: 'Condition', exact: true }).getByLabel('Field').selectOption(state.id);
  await dialog.getByLabel('Value', { exact: true }).fill('Ready');
  await saveView();
  await expect(criteria).toContainText('State is Ready');
  await expect(criteria).toContainText(`${nameCriterion}; ${rankCriterion}`);
  await expect(rows).toHaveText(descending ? ['Zulu', 'Bravo', 'Alpha'] : ['Alpha', 'Bravo', 'Zulu']);
  await expectSavedCriteria([filter], [nameSort, rankSort]);

  await editView();
  await sort(2).getByRole('button', { name: 'Move up', exact: true }).click();
  await saveView();
  const sortedOrder = descending ? ['Zulu', 'Alpha', 'Bravo'] : ['Bravo', 'Alpha', 'Zulu'];
  await expect(criteria).toContainText(`${rankCriterion}; ${nameCriterion}`);
  await expect(rows).toHaveText(sortedOrder);

  await page.reload({ waitUntil: 'networkidle' });
  await expect(criteria).toContainText('State is Ready');
  await expect(criteria).toContainText(`${rankCriterion}; ${nameCriterion}`);
  await expect(rows).toHaveText(sortedOrder);
  await expectSavedCriteria([filter], [rankSort, nameSort]);
  await editView();
  await expect(sort(1).getByLabel('Field')).toHaveValue(rank.id);
  await expect(sort(1).getByLabel('Direction')).toHaveValue(rankDirection);
  await expect(sort(2).getByLabel('Field')).toHaveValue('$title');
  await expect(sort(2).getByLabel('Direction')).toHaveValue(nameDirection);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await clearCriteria();

  await editView();
  await add.click();
  await saveView();
  await expect(criteria).toContainText('Name ascending');
  await expect(rows).toHaveText(['Alpha', 'Bravo', 'Hidden', 'Zulu']);
  await expectSavedCriteria([], [{ field: '$title', direction: 'asc' }]);
  await clearCriteria();
}
