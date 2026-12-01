import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { call, grant, ok, withSecondPerson } from './two-people-support.mjs';

export async function deletedStructuredLinksJourney(state) {
  const { page, context, origin, api } = state;
  const mutate = (route, data, method = 'POST') => ok(context, origin, method, route, { operationKey: randomUUID(), ...data });
  const container = (await api('/api/containers')).items.find(item => item.name === 'Handbook');
  const databaseTitle = 'Retired contract register';
  const recordTitle = 'Former supplier agreement';
  const value = 'Confidential agreement reference';
  const database = (await mutate('/api/databases', { containerId: container.id, title: databaseTitle })).value;
  const base = `/api/databases/${database.id}`;
  const field = { id: randomUUID(), name: 'Agreement reference', type: 'text', config: {}, position: 0 };
  const structure = await mutate(base + '/fields', { expectedRevisionId: database.revisionId, field });
  const view = { id: randomUUID(), name: 'Agreements', layout: 'table', filters: [], sorts: [], groups: [], calculations: {}, display: {}, position: 0 };
  await mutate(base + '/views', { expectedRevisionId: structure.value.revisionId, view });
  const record = (await mutate(base + '/records', { title: recordTitle, values: { [field.id]: value } })).value;
  const cascadeTitle = 'Another retired agreement';
  const cascadeValue = 'Confidential delivery reference';
  const cascade = (await mutate(base + '/records', { title: cascadeTitle, values: { [field.id]: cascadeValue } })).value;

  await grant(context, origin, database.pageId, 'browser-owner', 'full');
  await mutate(`/api/sharing/pages/${database.pageId}/inheritance`, {
    expectedRevisionId: (await api(`/api/pages/${database.pageId}`)).page.revisionId, restricted: true,
  }, 'PUT');

  await page.goto(origin + base.replace('/api/', '/app/'), { waitUntil: 'networkidle' });
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue(databaseTitle);
  const savedDatabase = new URL(page.url()).pathname;
  const savedCascade = new URL(await page.getByRole('main').getByRole('link', { name: cascadeTitle, exact: true }).getAttribute('href'), origin).pathname;
  await page.getByRole('main').getByRole('link', { name: recordTitle, exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue(recordTitle);
  await expect(page.locator('.record-fields-list')).toContainText(value);
  const savedRecord = new URL(page.url()).pathname;

  async function erase(pageId, confirmedPageIds) {
    await page.goto('about:blank');
    await mutate(`/api/archive/${pageId}`, {
      expectedRevisionId: (await api(`/api/pages/${pageId}`)).page.revisionId, action: 'trash',
    });
    const receipt = await mutate(`/api/archive/${pageId}/permanent-delete`, { confirmedPageIds });
    assert.deepEqual(receipt.value.deletedPageIds, [...confirmedPageIds].sort());
    return receipt.receipt.committedAt;
  }

  async function tombstone(path, kind, deletedAt, erasedText) {
    const response = await page.goto(origin + path, { waitUntil: 'networkidle' });
    assert.equal(response.status(), 200);
    assert.equal(new URL(page.url()).pathname, path);
    const article = page.getByRole('article', { name: `Deleted ${kind}` });
    await expect(article.getByRole('heading')).toHaveText(`Deleted ${kind}`);
    await expect(article.locator('time')).toHaveAttribute('datetime', deletedAt);
    await expect(article.locator('time')).toBeVisible();
    const html = await response.text();
    for (const text of erasedText) {
      assert.ok(!html.includes(text), 'Erased content must be absent from the emitted document.');
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    }
    const result = await call(context, origin, 'GET', path.replace('/app/', '/api/'));
    assert.equal(result.status, 404);
    assert.deepEqual(result.body, { code: 'PAGE_ERASED', message: 'This record was permanently deleted.', details: { kind, deletedAt } });
  }

  const deletedRecordAt = await erase(record.pageId, [record.pageId]);
  await tombstone(savedRecord, 'record', deletedRecordAt, [recordTitle, field.name, value]);
  assert.equal((await api(base)).database.page_id, database.pageId);

  const deletedDatabaseAt = await erase(database.pageId, [database.pageId, cascade.pageId]);
  const erasedText = [databaseTitle, recordTitle, cascadeTitle, field.name, value, cascadeValue];
  await tombstone(savedDatabase, 'database', deletedDatabaseAt, erasedText);
  await tombstone(savedRecord, 'record', deletedRecordAt, erasedText);
  await tombstone(savedCascade, 'record', deletedDatabaseAt, erasedText);

  await withSecondPerson(state, 1440, async ({ bob }) => {
    async function unavailable(path) {
      const response = await bob.page.goto(origin + path, { waitUntil: 'networkidle' });
      await expect(bob.page.getByRole('heading', { name: 'Content unavailable' })).toBeVisible();
      await expect(bob.page.getByRole('article', { name: /^Deleted / })).toHaveCount(0);
      assert.equal(new URL(bob.page.url()).pathname, path);
      const apiResponse = await call(bob.context, origin, 'GET', path.replace('/app/', '/api/'));
      return { documentStatus: response.status(), notice: await bob.page.getByRole('main').getByRole('alert').innerText(),
        apiStatus: apiResponse.status, body: apiResponse.body };
    }

    const unknownDatabase = `/app/databases/${randomUUID()}`;
    assert.deepEqual(await unavailable(savedDatabase), await unavailable(unknownDatabase));
    assert.deepEqual(await unavailable(savedRecord), await unavailable(`${savedDatabase}/records/${randomUUID()}`));
  });
  const wrongParent = await call(context, origin, 'GET', `/api/databases/${randomUUID()}/records/${record.pageId}`);
  assert.equal(wrongParent.status, 404);
  assert.deepEqual(wrongParent.body, { code: 'NOT_FOUND', message: 'Not found.' });
}
