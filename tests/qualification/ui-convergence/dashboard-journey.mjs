import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { call, grant, ok, restrictedPage } from './two-people-support.mjs';

const sourceName = 'Included delivery records';
const privateValues = ['Private supplier tariff', 'Private partner launch', 'Embargo market'];

async function assertDashboard(dashboard, expected) {
  const charts = [
    ['Record count by Stage', expected.stage],
    ['Sum of Cost by Team', expected.team],
    ['Record count by Market', expected.market],
  ];
  const tiles = dashboard.getByRole('article');
  await expect(tiles).toHaveCount(4);
  for (const [index, [title, series]] of charts.entries()) {
    const tile = tiles.nth(index);
    await expect(tile.getByRole('heading', { name: title, exact: true })).toBeVisible();
    const figure = tile.getByRole('figure');
    await expect(figure).toContainText(sourceName);
    await expect(figure.locator('strong').filter({ hasNotText: sourceName })).toHaveCount(series.length);
    for (const [label, value] of series)
      await expect(figure.getByText(label, { exact: true }).locator('..').locator('strong')).toHaveText(String(value));
  }
  const view = tiles.nth(3);
  await expect(view.getByRole('link', { name: sourceName, exact: true })).toBeVisible();
  await expect(view.getByRole('table').getByRole('link')).toHaveText(expected.rows);
  await expect(view.getByText(`${expected.rows.length} record${expected.rows.length === 1 ? '' : 's'}`, { exact: true })).toBeVisible();
}

/** Build, save and filter a dashboard through the native page editor and reader. */
export async function dashboardJourney({ origin }, { alice, bob }) {
  await ok(alice.context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Delivery operations', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  const dashboardPage = await restrictedPage({ context: alice.context, origin }, 'Delivery dashboard', []);
  await grant(alice.context, origin, dashboardPage.pageId, bob.id, 'view');
  async function mutate(route, data, method = 'POST') {
    return (await ok(alice.context, origin, method, route, { operationKey: randomUUID(), ...data })).value;
  }
  const database = await mutate('/api/databases', { containerId: dashboardPage.spaceId, title: 'Dashboard deliveries' });
  await grant(alice.context, origin, database.pageId, 'browser-owner', 'full');
  const databasePage = await ok(alice.context, origin, 'GET', `/api/pages/${database.pageId}`);
  await mutate(`/api/sharing/pages/${database.pageId}/inheritance`, {
    expectedRevisionId: databasePage.page.revisionId, restricted: true,
  }, 'PUT');
  const base = `/api/databases/${database.id}`;
  let revision = database.revisionId;
  const fields = [
    ['delivery-date', 'Delivery date', 'date'],
    ['delivery-stage', 'Stage', 'text'],
    ['delivery-team', 'Team', 'text'],
    ['delivery-market', 'Market', 'text'],
    ['delivery-cost', 'Cost', 'number'],
    ['delivery-included', 'Included', 'checkbox'],
  ];
  for (const [position, [id, name, type]] of fields.entries()) {
    revision = (await mutate(`${base}/fields`, {
      expectedRevisionId: revision, field: { id, name, type, config: {}, position },
    })).revisionId;
  }
  const view = {
    id: randomUUID(), name: sourceName, layout: 'table', position: 1,
    filters: [{ field: 'delivery-included', op: 'eq', value: true }],
    sorts: [{ field: '$title', direction: 'asc' }], groups: [], calculations: {},
    display: { visibleFieldIds: ['delivery-market'] },
  };
  await mutate(`${base}/views`, { expectedRevisionId: revision, view });
  for (const [title, date, cost, market, included, restricted] of [
    ['Early delivery', '2026-01-04', 10, 'Domestic', true, false],
    ['Final delivery', '2026-01-15T23:59:59.000Z', 20, 'Domestic', true, false],
    ['Later delivery', '2026-02-01', 30, 'Domestic', true, false],
    ['Undated delivery', null, 40, 'Domestic', true, false],
    [privateValues[0], '2026-01-15', 70, 'Domestic', true, true],
    [privateValues[1], '2026-01-15', 80, privateValues[2], true, true],
    ['Excluded by saved view', '2026-01-15', 900, 'Excluded market', false, false],
  ]) {
    const { pageId } = await mutate(`${base}/records`, {
      title, values: {
        'delivery-date': date, 'delivery-stage': 'Active', 'delivery-team': 'North',
        'delivery-market': market, 'delivery-cost': cost, 'delivery-included': included,
      },
    });
    if (restricted) {
      await grant(alice.context, origin, pageId, 'browser-owner', 'full');
      const document = await ok(alice.context, origin, 'GET', `/api/pages/${pageId}`);
      await mutate(`/api/sharing/pages/${pageId}/inheritance`, { expectedRevisionId: document.page.revisionId, restricted: true }, 'PUT');
    }
  }

  const url = `${origin}/app/pages/${dashboardPage.pageId}`;
  await alice.page.goto(url, { waitUntil: 'networkidle' });
  await alice.page.getByRole('button', { name: /Add block/ }).click();
  await alice.page.getByPlaceholder('Type to search').fill('Database dashboard');
  await alice.page.getByRole('option', { name: 'Database dashboard', exact: true }).click();
  const dashboard = alice.page.getByRole('region', { name: 'Database dashboard', exact: true });
  await dashboard.getByRole('button', { name: 'Edit dashboard' }).click();
  const dialog = alice.page.getByRole('dialog', { name: 'Edit database dashboard' });
  for (const [index, group] of ['delivery-stage', 'delivery-team', 'delivery-market', null].entries()) {
    const kind = group ? 'Chart' : 'Saved view';
    await dialog.getByRole('button', { name: `Add ${kind.toLowerCase()}`, exact: true }).click();
    const tile = dialog.getByRole('group', { name: `${kind} ${index + 1}`, exact: true });
    await tile.getByRole('combobox', { name: 'Database', exact: true }).selectOption(database.id);
    await tile.getByRole('combobox', { name: 'Saved view', exact: true }).selectOption(view.id);
    await tile.getByRole('combobox', { name: 'Date field', exact: true }).selectOption('delivery-date');
    if (group) await tile.getByRole('combobox', { name: 'Group', exact: true }).selectOption(group);
    if (group === 'delivery-team') {
      await tile.getByRole('combobox', { name: 'Measure', exact: true }).selectOption('delivery-cost');
      await tile.getByRole('combobox', { name: 'Calculation', exact: true }).selectOption('sum');
    }
  }
  await dialog.getByRole('button', { name: 'Save dashboard' }).click();
  await expect(dialog).toBeHidden();
  await alice.page.reload({ waitUntil: 'networkidle' });
  await assertDashboard(dashboard, {
    stage: [['Active', 6]], team: [['North', 250]], market: [['Domestic', 5], [privateValues[2], 1]],
    rows: ['Early delivery', 'Final delivery', 'Later delivery', privateValues[1], privateValues[0], 'Undated delivery'],
  });

  async function applyRange(panel, day, from = day) {
    await panel.getByLabel('From', { exact: true }).fill(from);
    await panel.getByLabel('Through', { exact: true }).fill(day);
    await panel.getByRole('button', { name: 'Apply range' }).click();
  }
  await applyRange(dashboard, '2026-01-15');
  await assertDashboard(dashboard, {
    stage: [['Active', 3]], team: [['North', 170]], market: [['Domestic', 2], [privateValues[2], 1]],
    rows: ['Final delivery', privateValues[1], privateValues[0]],
  });

  // The saved view is independent of a dashboard reader's filter.
  const source = await ok(alice.context, origin, 'GET', `${base}/views/${view.id}`);
  assert.equal(source.records.length, 6);
  assert.deepEqual(source.view.filters, view.filters);

  // Dashboard access alone grants no database or record access.
  await bob.page.goto(url, { waitUntil: 'networkidle' });
  const reader = bob.page.getByRole('region', { name: 'Database dashboard', exact: true });
  await expect(reader.getByText('Tile source is unavailable.', { exact: true })).toHaveCount(4);
  await expect(reader).not.toContainText(sourceName);
  const { value: sourceGrant } = await grant(alice.context, origin, database.pageId, bob.id, 'view');
  await bob.page.reload({ waitUntil: 'networkidle' });
  await expect(reader.getByRole('button', { name: 'Edit dashboard' })).toHaveCount(0);
  await assertDashboard(reader, {
    stage: [['Active', 4]], team: [['North', 100]], market: [['Domestic', 4]],
    rows: ['Early delivery', 'Final delivery', 'Later delivery', 'Undated delivery'],
  });
  const filtered = bob.page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.includes('/dashboards/') && url.searchParams.get('from') === '2026-01-15';
  });
  await applyRange(reader, '2026-01-15');
  const response = await filtered;
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['cache-control'], 'private, no-store');
  const payload = await response.text();
  for (const value of privateValues) {
    assert.ok(!payload.includes(value), `Restricted value in dashboard response: ${value}`);
    await expect(reader).not.toContainText(value);
  }
  await assertDashboard(reader, {
    stage: [['Active', 1]], team: [['North', 20]], market: [['Domestic', 1]], rows: ['Final delivery'],
  });

  const endpoint = new URL(response.url()).pathname;
  assert.equal((await call(bob.context, origin, 'GET', `${endpoint}?from=2026-02-01&to=2026-01-15`)).status, 400);
  await applyRange(reader, '2026-01-15', '2026-02-01');
  await expect(reader.getByRole('alert')).toHaveText('The end date must be on or after the start date.');
  await reader.getByRole('button', { name: 'Clear range' }).click();
  await expect(reader.getByRole('link', { name: 'Undated delivery', exact: true })).toBeVisible();

  await bob.page.bringToFront();
  await applyRange(reader, '2026-01-15');
  await assertDashboard(reader, {
    stage: [['Active', 1]], team: [['North', 20]], market: [['Domestic', 1]], rows: ['Final delivery'],
  });
  await mutate(`${base}/records`, {
    title: 'Added while open', values: {
      'delivery-date': '2026-01-15', 'delivery-stage': 'Active', 'delivery-team': 'North',
      'delivery-market': 'Domestic', 'delivery-cost': 5, 'delivery-included': true,
    },
  });
  await assertDashboard(reader, {
    stage: [['Active', 2]], team: [['North', 25]], market: [['Domestic', 2]],
    rows: ['Added while open', 'Final delivery'],
  });
  await grant(alice.context, origin, database.pageId, bob.id, 'view', { id: sourceGrant.id, revoke: true });
  await expect(reader.getByText('Tile source is unavailable.', { exact: true })).toHaveCount(4);
  await expect(reader).not.toContainText('Added while open');
}
