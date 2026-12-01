import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { ok } from './two-people-support.mjs';

export async function boardGroupsJourney({ page, context, origin, api }) {
  const container = (await api('/api/containers')).items.find(item => item.name === 'Handbook');
  const post = async (path, body) => (await ok(context, origin, 'POST', path, { operationKey: randomUUID(), ...body })).value;
  const database = await post('/api/databases', { containerId: container.id, title: 'Board assignments' });
  const base = '/api/databases/' + database.id;
  const field = { id: randomUUID(), type: 'person', name: 'Assignees', position: 0, config: {} };
  const structure = await post(base + '/fields', { expectedRevisionId: database.revisionId, field });
  const view = { id: randomUUID(), layout: 'board', name: 'Assignments', groups: [{ field: field.id }],
    filters: [], sorts: [], calculations: {}, display: {}, position: 0 };
  await post(base + '/views', { expectedRevisionId: structure.revisionId, view });
  await post(base + '/records', { title: 'Owner example', values: { [field.id]: ['browser-owner'] } });
  await post(base + '/records', { title: 'Reader example', values: { [field.id]: ['browser-reader'] } });
  await post(base + '/records', { title: 'Unassigned', values: { [field.id]: [] } });
  await page.goto(origin + '/app/databases/' + database.id + '?view=' + view.id, { waitUntil: 'networkidle' });
  const names = (await api('/api/members')).items;
  const owner = names.find(item => item.id === 'browser-owner').displayName;
  const reader = names.find(item => item.id === 'browser-reader').displayName;
  const column = label => page.getByRole('region', { name: label, exact: true });
  await expect(column('No value').getByRole('link', { name: 'Unassigned' })).toBeVisible();
  await column(owner).getByRole('button', { name: 'New in ' + owner }).click();
  const dialog = page.getByRole('dialog', { name: 'New record' });
  await dialog.getByLabel('Name', { exact: true }).fill('Board follow-up');
  await dialog.getByRole('button', { name: 'Create record' }).click();
  const card = name => column(name).getByRole('link', { name: 'Board follow-up' });
  await expect(card(owner)).toBeVisible();
  const id = await card(owner).getAttribute('data-record-id');
  await column(owner).getByRole('button', { name: 'Move Board follow-up to another group' }).click();
  await page.getByRole('menuitem', { name: reader, exact: true }).click();
  await expect(card(reader)).toBeVisible();
  assert.deepEqual((await api(base + '/records/' + id)).values[field.id], ['browser-reader']);
  await page.getByRole('searchbox', { name: 'Find in this view' }).fill('Board follow-up');
  await expect(column(reader).locator('header')).toHaveText(reader + '1');
  await expect(column(owner).locator('header')).toHaveText(owner + '0');
}
