import { boardGroupsJourney } from './board-groups-journey.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';

/** Identity comes from the shared harness; all database setup and assertions use real public routes. */
export async function databaseJourney(state) {
  const { page, origin, context, api } = state;
  async function mutate(route, data, method = 'POST') {
    const response = await context.request.fetch(origin + route, {
      method, data: { operationKey: randomUUID(), ...data },
    });
    assert.ok(response.ok(), await response.text());
    return (await response.json()).value;
  }
  const container = (await api('/api/containers')).items.find(item => item.name === 'Handbook');
  assert.ok(container);
  const database = await mutate('/api/databases', { containerId: container.id, title: 'Field operations' });
  const base = `/api/databases/${database.id}`;
  const keep = { id: randomUUID(), name: 'Notes', type: 'text', config: {}, position: 0 };
  const remove = { id: randomUUID(), name: 'Retired field', type: 'text', config: {}, position: 1 };
  const hidden = { id: randomUUID(), name: 'Hidden details', type: 'text', config: {}, position: 2 };
  let revision = database.revisionId;
  for (const field of [keep, remove, hidden]) {
    revision = (await mutate(base + '/fields', { expectedRevisionId: revision, field })).revisionId;
  }
  const view = {
    id: randomUUID(), name: 'Operations', layout: 'table', filters: [], sorts: [], groups: [],
    calculations: {}, display: { visibleFieldIds: [keep.id, remove.id] }, position: 0,
  };
  await mutate(base + '/views', { expectedRevisionId: revision, view });
  const title = 'Selected, "quoted" record';
  const record = await mutate(base + '/records', {
    title, values: { [keep.id]: 'Before export', [remove.id]: 'Retained', [hidden.id]: 'Do not export hidden details' },
  });
  await mutate(base + '/records', { title: 'Other record', values: { [keep.id]: 'Outside the search' } });
  await page.goto(`${origin}/app/databases/${database.id}`, { waitUntil: 'networkidle' });

  await page.getByRole('region', { name: 'Records table', exact: true })
    .getByRole('button', { name: 'New record', exact: true }).click();
  const intake = page.getByRole('dialog', { name: 'New record', exact: true });
  await expect(intake.getByRole('textbox', { name: hidden.name, exact: true })).toHaveCount(0);
  await intake.getByRole('textbox', { name: 'Name', exact: true }).fill('New intake');
  await intake.getByRole('textbox', { name: keep.name, exact: true }).fill('Intake reference 042');
  await intake.getByRole('button', { name: 'Create record', exact: true }).click();
  await expect(intake).not.toBeVisible();
  const find = page.getByRole('searchbox', { name: 'Find in this view', exact: true });
  await find.fill('REFERENCE 042');
  await expect(page.getByRole('link', { name: 'New intake', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: title, exact: true })).toHaveCount(0);
  await find.fill('Do not export hidden details');
  await expect(page.getByRole('link', { name: title, exact: true })).toHaveCount(0);
  await expect(page.getByText('No records match this view.', { exact: true })).toBeVisible();
  await find.fill('Selected');
  await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible();
  await find.fill('');

  async function openRemoval() {
    await page.getByRole('button', { name: 'Fields', exact: true }).click();
    await page.getByRole('menuitem', { name: remove.name, exact: true }).click();
    await page.getByRole('dialog', { name: 'Field settings', exact: true })
      .getByRole('button', { name: 'Remove field', exact: true }).click();
    return page.getByRole('dialog', { name: 'Remove this field?', exact: true });
  }
  let dialog = await openRemoval();
  // Impact must be visible before a destructive request; Cancel leaves the field intact.
  await expect(dialog).toContainText(remove.name);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.ok((await api(base)).fields.some(field => field.id === remove.id));

  dialog = await openRemoval();
  await dialog.getByRole('button', { name: 'Remove field', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  assert.ok((await api(base)).fields.some(field => field.id === remove.id));
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const cleared = page.waitForResponse(response => response.url().endsWith(`/records/${record.pageId}`)
    && response.request().method() === 'PATCH');
  await page.getByRole('row').filter({ has: page.getByRole('link', { name: title, exact: true }) })
    .getByRole('textbox', { name: remove.name, exact: true }).fill('');
  assert.ok((await cleared).ok());
  await expect.poll(async () => (await api(base + '/records/' + record.pageId)).values[remove.id]).toBeNull();
  dialog = await openRemoval();
  await dialog.getByRole('button', { name: 'Remove field', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  assert.equal((await api(base)).fields.some(field => field.id === remove.id), false);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('textbox', { name: remove.name, exact: true })).toHaveCount(0);

  // Export re-reads authorized data rather than downloading the stale rendered snapshot.
  await find.fill('export');
  await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible();
  const current = await api(base + '/records/' + record.pageId);
  const note = '=Fresh, "quoted"\nsecond line';
  await mutate(base + '/records/' + record.pageId, {
    expectedRevisionId: current.revisionId, values: { [keep.id]: note },
  }, 'PATCH');
  await find.fill('second line');
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export view CSV', exact: true }).click();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /\.csv$/);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString('utf8');
  assert.equal(csv, `"Name","Notes"\r\n"Selected, ""quoted"" record","'=Fresh, ""quoted""\nsecond line"\r\n`);
  assert.equal((await api(base + '/records/' + record.pageId)).values[keep.id], note);

  await find.fill('');
  for (const name of ['Archive C', 'Archive A', 'Archive B']) {
    await mutate(base + '/records', { title: name, values: { [keep.id]: name.endsWith('C') ? 'Team 2' : 'Team 1' } });
  }
  const settings = page.getByRole('dialog', { name: 'View settings' });
  async function openSettings() {
    await page.getByRole('button', { name: 'View options' }).click();
    await page.getByRole('menuitem', { name: 'View settings' }).click();
  }
  await openSettings();
  await settings.getByRole('button', { name: 'Add condition', exact: true }).click();
  const condition = settings.getByRole('group', { name: 'Condition', exact: true });
  await condition.getByLabel('Field', { exact: true }).selectOption(keep.id);
  await condition.getByLabel('Condition', { exact: true }).selectOption('contains');
  await condition.getByLabel('Value', { exact: true }).fill('Team');
  await settings.getByRole('button', { name: 'Add sort' }).click();
  await settings.getByRole('group', { name: 'Sort 1' }).getByLabel('Sort by').selectOption(keep.id);
  await settings.getByRole('button', { name: 'Add sort' }).click();
  await settings.getByRole('group', { name: 'Sort 2' }).getByLabel('Direction').selectOption('desc');
  await settings.getByRole('button', { name: 'Save view' }).click();
  await expect(settings).toBeHidden({ timeout: 20000 });
  await page.reload({ waitUntil: 'networkidle' });
  const table = page.getByRole('region', { name: 'Records table', exact: true });
  await expect(table.getByRole('link')).toHaveText(['Archive B', 'Archive A', 'Archive C']);
  await openSettings();
  await expect(settings.getByRole('group', { name: 'Sort 2' }).getByLabel('Direction')).toHaveValue('desc');
  await settings.getByRole('button', { name: 'Save view' }).click();
  await expect(settings).toBeHidden({ timeout: 20000 });
  await expect(page.getByLabel('Applied view criteria')).toContainText('Notes ascending; Name descending');
  await page.getByRole('button', { name: 'Clear filters and sorts' }).click();
  await expect(table.getByRole('link', { name: title, exact: true })).toBeVisible();
  const saved = (await api(base)).views.find(item => item.id === view.id);
  assert.deepEqual(saved.sorts, []);
  assert.deepEqual(saved.filters, []);
  await boardGroupsJourney(state);
}
