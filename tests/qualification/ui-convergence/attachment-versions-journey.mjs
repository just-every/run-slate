import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { setupWorkspace } from './browser-support.mjs';
import { ok } from './two-people-support.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function policyPdf(width) {
  const document = await PDFDocument.create();
  document.addPage([width, 400]);
  return Buffer.from(await document.save());
}

async function download(page, link, expected) {
  const pending = page.waitForEvent('download');
  await link.click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), 'policy.pdf');
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  assert.deepEqual(bytes, expected);
  assert.equal(hash(bytes), hash(expected));
}

export async function attachmentVersionsJourney(state) {
  await setupWorkspace(state);
  const { page, context, origin, api } = state;
  const container = (await ok(context, origin, 'POST', '/api/containers', {
    operationKey: randomUUID(), name: 'Private policy files', visibility: 'private',
  })).value;
  const pageId = (await ok(context, origin, 'POST', '/api/pages', {
    operationKey: randomUUID(), containerId: container.id, title: 'Attachment binder',
  })).value.pageId;
  const pagePath = `/app/pages/${pageId}`;
  await page.goto(origin + pagePath, { waitUntil: 'networkidle' });
  const first = await policyPdf(500), second = await policyPdf(600);
  assert.notEqual(hash(first), hash(second));

  await page.getByRole('button', { name: /Add block/ }).click();
  await page.getByRole('option', { name: 'File attachment', exact: true }).click();
  const lastBlock = page.locator('[data-page-editor] [data-block-id]').last();
  const blockId = await lastBlock.getAttribute('data-block-id');
  const block = page.locator(`[data-page-editor] [data-block-id="${blockId}"]`);
  await block.getByRole('button', { name: 'Upload', exact: true }).click();
  async function submit(title, action, bytes, note, name = 'policy.pdf') {
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await dialog.getByLabel('File', { exact: true }).setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
    if (note) await dialog.getByLabel('Version note (optional)').fill(note);
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await expect(dialog).not.toBeVisible();
  }
  await submit('Add a file', 'Upload file', first);
  await expect(block).toContainText('Version 1');
  const before = await api(`/api/pages/${pageId}`);
  assert.equal(before.blocks.at(-1).attachment.version, 1);

  await page.getByRole('button', { name: /Add block/ }).click();
  await page.getByRole('option', { name: 'File attachment', exact: true }).click();
  await lastBlock.getByRole('button', { name: 'Upload', exact: true }).click();
  await submit('Add a file', 'Upload file', second, 'Approved revision');
  assert.equal((await api(`/api/pages/${pageId}`)).blocks.filter(item => item.blockType === 'media').length, 1);
  await expect(block).toContainText('Version 2');
  await block.getByRole('button', { name: 'Attachment history', exact: true }).click();
  const history = block.getByRole('region', { name: 'Attachment history' });
  const secondRow = history.getByRole('listitem').filter({ hasText: 'Version 2' });
  await expect(secondRow).toContainText('Version 2 · Latest');
  await expect(secondRow).toContainText('Approved revision');
  await expect(secondRow).toContainText(hash(second));
  await expect(history.getByRole('listitem').filter({ hasText: 'Version 1' })).toContainText(hash(first));
  await download(page, history.getByRole('link', { name: 'Download version 1' }), first);
  await download(page, history.getByRole('link', { name: 'Download version 2' }), second);

  await history.getByRole('button', { name: 'Restore version 1' }).click();
  const restore = page.getByRole('dialog', { name: 'Restore version 1?' });
  await restore.getByRole('button', { name: 'Restore version', exact: true }).click();
  await expect(restore).not.toBeVisible();
  await expect(history.getByRole('listitem')).toHaveCount(3);
  await expect(history.getByRole('listitem').first()).toContainText('Version 3 · Latest');
  await expect(history.getByRole('listitem').first()).toContainText(hash(first));
  await download(page, history.getByRole('link', { name: 'Download version 3' }), first);
  const deniedPath = await history.getByRole('link', { name: 'Download version 1' }).getAttribute('href');

  await page.goto(`${origin}${pagePath}?revision=${before.workingRevisionId}`, { waitUntil: 'networkidle' });
  const preview = page.locator('.revision-preview');
  await expect(preview).toContainText('Version 1');
  await download(page, preview.getByRole('link', { name: 'Download', exact: true }), first);
  const historicalPath = await preview.getByRole('link', { name: 'Download', exact: true }).getAttribute('href');

  await page.goto(origin + pagePath, { waitUntil: 'networkidle' });
  await block.getByRole('button', { name: 'Replace file', exact: true }).click();
  await submit('Replace file', 'Replace file', second, undefined, 'renamed-policy.pdf');
  await expect(block).toContainText('Version 4');
  await expect(block).toContainText('renamed-policy.pdf');

  await block.getByRole('button', { name: 'Attachment history', exact: true }).click();
  await expect(history.getByRole('listitem').first()).toContainText('Version 4 · Latest');
  await block.locator('figure').evaluate((figure, bytes) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], 'policy.pdf', { type: 'application/pdf' }));
    figure.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, Array.from(first));
  const drop = page.getByRole('dialog', { name: 'Replace file', exact: true });
  await expect(drop).toContainText('policy.pdf');
  await drop.getByRole('button', { name: 'Replace file', exact: true }).click();
  await expect(drop).not.toBeVisible();
  await expect(block).toContainText('Version 5');
  await expect(history.getByRole('listitem').first()).toContainText('Version 5 · Latest');


  await state.switchIdentity('reader');
  assert.equal((await context.request.get(origin + deniedPath)).status(), 404);
  assert.equal((await context.request.get(origin + historicalPath)).status(), 404);
}
