import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect as playwrightExpect } from '@playwright/test';
import { call, editable, grant, ok, withSecondPerson } from './two-people-support.mjs';

// Allow first load and save requests to settle. The live refresh and access checks each set their own five-second bounds.
const expect = playwrightExpect.configure({ timeout: 20000 });

export async function databaseEmbedJourney(state, width) {
  const { api, context, origin, page } = state;
  const containerId = (await api('/api/containers')).items.find(item => item.name === 'Handbook').id;
  const mutate = (method, route, input) => ok(context, origin, method, route, { operationKey: randomUUID(), ...input });
  const { value: database } = await mutate('POST', '/api/databases', { containerId, title: 'Conference projects' });
  const base = `/api/databases/${database.id}`;
  const status = { id: randomUUID(), name: 'Phase', type: 'text', config: {}, position: 0 };
  const score = { id: randomUUID(), name: 'Priority', type: 'number', config: {}, position: 1 };
  const note = { id: randomUUID(), name: 'Update', type: 'text', config: {}, position: 2 };
  let revision = database.revisionId;
  for (const field of [status, score, note]) {
    revision = (await mutate('POST', base + '/fields', { expectedRevisionId: revision, field })).value.revisionId;
  }
  const view = {
    id: randomUUID(), name: 'Active projects', layout: 'table', position: 0,
    filters: [{ field: status.id, op: 'eq', value: 'Active' }],
    sorts: [{ field: '$title', direction: 'asc' }],
    groups: [], calculations: {}, display: { visibleFieldIds: [score.id, note.id] },
  };
  await mutate('POST', base + '/views', { expectedRevisionId: revision, view });
  const addRecord = async (title, priority, phase = 'Active', update = '') =>
    (await mutate('POST', base + '/records', { title, values: { [status.id]: phase, [score.id]: priority, [note.id]: update } })).value;
  const alpha = await addRecord('Alpha launch', 10, 'Active', 'Waiting for review');
  const beta = await addRecord('Beta launch', 10);
  const privateRecord = await addRecord('Confidential launch', 30, 'Active', 'Private project details');
  const low = await addRecord('Low priority launch', 1);
  await addRecord('Archived launch', 40, 'Archived');
  const paragraphId = randomUUID();
  const { value: host } = await mutate('POST', '/api/pages', {
    containerId, title: 'Launch briefing',
    blocks: [{ id: paragraphId, blockType: 'paragraph', treePosition: 'a', content: { text: [] } }],
  });
  const viewPath = `${base}/views/${view.id}`;
  const hostPath = `/app/pages/${host.pageId}`;
  const region = browserPage => browserPage.getByRole('region', { name: 'Database view', exact: true });
  const recordTitles = browserPage => region(browserPage).locator('tbody [data-record-id]');
  const hydrated = locator => locator.evaluate(element => Object.keys(element).some(key => key.startsWith('__reactProps')));
  const readSource = async () => {
    const result = await api(viewPath);
    return { view: result.view, ids: result.records.map(record => record.pageId) };
  };
  const source = await readSource();
  assert.deepEqual(source.ids, [alpha.pageId, beta.pageId, privateRecord.pageId, low.pageId]);

  await withSecondPerson(state, width, async ({ bob, record }) => {
    // Both readers have view access to the database and host. Only the owner can read the restricted row.
    for (const [pageId, reader] of [[database.pageId, true], [host.pageId, true], [privateRecord.pageId, false]]) {
      await grant(context, origin, pageId, 'browser-owner', 'full');
      if (reader) await grant(context, origin, pageId, bob.id, 'view');
      await mutate('PUT', `/api/sharing/pages/${pageId}/inheritance`, {
        expectedRevisionId: (await api(`/api/pages/${pageId}`)).page.revisionId, restricted: true,
      });
    }
    assert.equal((await call(bob.context, origin, 'GET', `/api/pages/${privateRecord.pageId}`)).status, 404);
    await page.goto(origin + hostPath, { waitUntil: 'domcontentloaded' });
    const paragraph = editable(page, paragraphId);
    // The editable is visible in the server HTML before its slash handler attaches.
    await expect.poll(() => hydrated(paragraph)).toBe(true);
    await paragraph.press('/');
    const menu = page.getByRole('option', { name: 'Database', exact: true });
    await expect(menu).toBeVisible();
    await menu.click();

    const dialog = page.getByRole('dialog', { name: 'Database embed settings' });
    await region(page).getByRole('button', { name: 'Choose database view' }).click();
    await dialog.getByLabel('Database', { exact: true }).selectOption(database.id);
    await dialog.getByLabel('Saved view', { exact: true }).selectOption(view.id);
    await dialog.getByRole('button', { name: 'Save embed' }).click();
    await expect(dialog).toBeHidden();
    await expect(recordTitles(page)).toHaveText(['Alpha launch', 'Beta launch', 'Confidential launch', 'Low priority launch']);

    await region(page).getByRole('button', { name: 'Edit database embed' }).click();
    await dialog.getByRole('button', { name: 'Add condition', exact: true }).click();
    await dialog.getByLabel('Field', { exact: true }).selectOption(score.id);
    await dialog.getByLabel('Condition', { exact: true }).selectOption('gte');
    await dialog.getByLabel('Value', { exact: true }).fill('10');
    await dialog.getByLabel('Sorting', { exact: true }).selectOption('custom');
    const firstSort = dialog.getByRole('group', { name: 'Sort 1', exact: true });
    await firstSort.getByLabel('Sort by', { exact: true }).selectOption(score.id);
    await firstSort.getByLabel('Direction', { exact: true }).selectOption('desc');
    await dialog.getByRole('button', { name: 'Add sort', exact: true }).click();
    const secondSort = dialog.getByRole('group', { name: 'Sort 2', exact: true });
    await secondSort.getByLabel('Direction', { exact: true }).selectOption('desc');
    await dialog.getByRole('button', { name: 'Save embed' }).click();
    await expect(dialog).toBeHidden();
    await expect(recordTitles(page)).toHaveText(['Confidential launch', 'Beta launch', 'Alpha launch']);

    const definition = { databaseId: database.id, viewId: view.id, filters: [{ field: score.id, op: 'gte', value: 10 }],
      sorts: [{ field: score.id, direction: 'desc' }, { field: '$title', direction: 'desc' }] };
    await expect.poll(async () => (await api(`/api/pages/${host.pageId}`)).blocks
      .find(block => block.blockType === 'database-view')?.content).toEqual({ definition });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(recordTitles(page)).toHaveText(['Confidential launch', 'Beta launch', 'Alpha launch']);
    const editEmbed = region(page).getByRole('button', { name: 'Edit database embed' });
    // The settings button can also be visible before its click handler attaches.
    await expect.poll(() => hydrated(editEmbed)).toBe(true);
    await editEmbed.click();
    await expect(dialog.getByLabel('Sorting', { exact: true })).toHaveValue('custom', { timeout: 15000 });
    await expect(firstSort.getByLabel('Sort by', { exact: true })).toHaveValue(score.id);
    await expect(secondSort.getByLabel('Sort by', { exact: true })).toHaveValue('$title');
    await expect(secondSort.getByLabel('Direction', { exact: true })).toHaveValue('desc');
    await dialog.getByLabel('Value', { exact: true }).fill('9');
    await dialog.getByRole('button', { name: 'Save embed' }).click();
    await expect(dialog).toBeHidden();
    definition.filters[0].value = 9;
    await expect.poll(async () => (await api(`/api/pages/${host.pageId}`)).blocks
      .find(block => block.blockType === 'database-view')?.content).toEqual({ definition });
    assert.deepEqual(await readSource(), source, 'Editing the embed leaves the saved view and its results unchanged.');

    const queryPath = viewPath + '/query';
    const response = bob.page.waitForResponse(http => new URL(http.url()).pathname === queryPath && http.request().method() === 'POST');
    await bob.page.goto(origin + hostPath, { waitUntil: 'domcontentloaded' });
    const result = await response;
    assert.equal(result.status(), 200);
    const body = await result.text();
    assert.deepEqual(JSON.parse(body).records.map(record => record.pageId), [beta.pageId, alpha.pageId]);
    for (const secret of [privateRecord.pageId, 'Confidential launch', 'Private project details']) {
      assert.ok(!body.includes(secret), 'The reader never receives the restricted row.');
    }
    await expect(recordTitles(bob.page)).toHaveText(['Beta launch', 'Alpha launch']);
    await expect(region(bob.page).getByRole('button', { name: 'Edit database embed' })).toHaveCount(0);
    await expect(region(bob.page).getByRole('link', { name: 'Alpha launch' })).toHaveAttribute('href',
      `/app/databases/${database.id}/records/${alpha.pageId}?view=${view.id}`);

    const before = await api(base + '/records/' + alpha.pageId);
    await mutate('PATCH', base + '/records/' + alpha.pageId, {
      expectedRevisionId: before.revisionId, values: { ...before.values, [note.id]: 'Ready to launch' },
    });
    const committedAt = performance.now();
    await Promise.all([page, bob.page].map(browserPage =>
      expect(region(browserPage).getByRole('cell', { name: 'Ready to launch', exact: true })).toBeVisible({ timeout: 5000 })));
    const elapsed = performance.now() - committedAt;
    assert.ok(elapsed <= 5000, `Both open pages must update within five seconds, took ${Math.round(elapsed)} ms.`);
    record('databaseEmbedRefreshMs', Math.round(elapsed));

    const hostGrant = (await api(`/api/sharing/pages/${host.pageId}`)).items.find(item => item.principalId === bob.id);
    await grant(context, origin, host.pageId, bob.id, 'view', { id: hostGrant.id, revoke: true });
    const { databaseId, viewId, ...criteria } = definition;
    const denied = await call(bob.context, origin, 'POST', queryPath, { pageId: host.pageId, ...criteria });
    assert.equal(denied.status, 404, 'An embed query requires access to its host as well as its database.');
    assert.equal((await call(bob.context, origin, 'GET', viewPath)).status, 200);
    await expect(recordTitles(bob.page)).toHaveCount(0, { timeout: 5000 });
  });
}
