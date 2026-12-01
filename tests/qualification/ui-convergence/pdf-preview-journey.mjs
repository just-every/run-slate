import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { grant, ok, withSecondPerson } from './two-people-support.mjs';

const name = 'Field notes.pdf';
const secondPageText = 'Orchard field notes';
const iframe = 'iframe[title="PDF preview · Field notes.pdf"]';

async function fixture() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('First page introduction', { x: 48, y: 750, size: 24, font });
  pdf.addPage().drawText(secondPageText, { x: 48, y: 750, size: 24, font });
  pdf.addJavaScript('OnOpen', 'app.alert("Embedded PDF script ran");');
  return Buffer.from(await pdf.save());
}

function observeBrowser(context, origin) {
  const outbound = [], dialogs = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) outbound.push(url.href);
  });
  context.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  return () => {
    assert.deepEqual(outbound, [], 'All preview requests stay on the deployment origin.');
    assert.deepEqual(dialogs, [], 'The embedded PDF JavaScript did not run.');
  };
}

async function openPreview(page) {
  await page.getByText('Preview PDF', { exact: true }).click();
  await expect(page.locator(iframe)).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
  const frame = page.frameLocator(iframe);
  await expect(frame.getByText('Page 1 of 2', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(frame.locator('#sheet canvas')).toBeVisible();
  return frame;
}

async function findPageTwo(frame) {
  await frame.getByRole('searchbox', { name: 'Find in PDF' }).fill('orchard');
  await frame.getByRole('button', { name: 'Find', exact: true }).click();
  await expect(frame.getByText('Match 1 of 1', { exact: true })).toBeVisible();
  await expect(frame.getByText('Page 2 of 2', { exact: true })).toBeVisible();
  await expect(frame.locator('.textLayer [data-match]')).toHaveText(secondPageText);
  await expect(frame.locator('#sheet canvas')).toBeVisible();
}

async function assertRaw(context, url, bytes) {
  const response = await context.request.get(url);
  assert.equal(response.status(), 200);
  assert.equal(response.headers()['content-type'], 'application/pdf');
  assert.match(response.headers()['content-disposition'], /^attachment;/);
  assert.equal(response.headers()['x-content-type-options'], 'nosniff');
  assert.deepEqual(await response.body(), bytes);
}

export async function pdfPreviewJourney(state) {
  const { page, context, origin } = state;
  await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Field notes', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  const bytes = await fixture();
  const checkOwner = observeBrowser(context, origin);
  const space = (await ok(context, origin, 'POST', '/api/containers', {
    operationKey: randomUUID(), name: 'Private PDF files', visibility: 'private',
  })).value;
  const pageId = (await ok(context, origin, 'POST', '/api/pages', {
    operationKey: randomUUID(), containerId: space.id, title: 'PDF attachments',
  })).value.pageId;
  const pagePath = `/api/pages/${pageId}`;
  await page.goto(`${origin}/app/pages/${pageId}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Add block/ }).click();
  await page.getByRole('option', { name: 'File attachment', exact: true }).click();
  const block = page.locator('[data-page-editor] [data-block-id]').last();
  await block.getByRole('button', { name: 'Upload', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a file', exact: true });
  await dialog.getByLabel('File', { exact: true }).setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
  const upload = page.waitForResponse(response => response.url() === origin + '/api/media' && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Upload file', exact: true }).click();
  const response = await upload;
  assert.equal(response.status(), 200);
  const { value: file } = await response.json();
  await expect.poll(async () => (await ok(context, origin, 'GET', pagePath))
    .blocks.some(block => block.content.source?.fileId === file.id)).toBe(true);
  // The actor harness adds a browser-wide header for rate accounting. Match
  // ordinary browser requests inside the opaque frame, where a custom header
  // would trigger a CORS preflight for every public renderer asset.
  await context.setExtraHTTPHeaders({});
  await page.reload({ waitUntil: 'networkidle' });

  const frame = await openPreview(page);
  await frame.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(frame.getByText('Page 2 of 2', { exact: true })).toBeVisible();
  await frame.getByRole('button', { name: 'Previous page', exact: true }).click();
  await findPageTwo(frame);
  const beforeZoom = await frame.locator('#sheet canvas').evaluate(canvas => canvas.getBoundingClientRect().width);
  await frame.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(frame.getByText('125%', { exact: true })).toBeVisible();
  await expect.poll(() => frame.locator('#sheet canvas').evaluate(canvas => canvas.getBoundingClientRect().width)).toBeGreaterThan(beforeZoom);

  await frame.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect(frame.getByRole('button', { name: 'Exit full screen', exact: true })).toBeVisible();
  assert.ok(await page.evaluate(() => document.fullscreenElement instanceof HTMLIFrameElement));
  await frame.getByRole('searchbox', { name: 'Find in PDF' }).fill('introduction');
  await frame.getByRole('button', { name: 'Find', exact: true }).click();
  await expect(frame.getByText('Page 1 of 2', { exact: true })).toBeVisible();
  await findPageTwo(frame);
  const pendingDownload = page.waitForEvent('download');
  await frame.getByRole('link', { name: 'Download', exact: true }).click();
  const download = await pendingDownload;
  assert.equal(download.suggestedFilename(), name);
  assert.deepEqual(await readFile(await download.path()), bytes);
  await frame.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await assertRaw(context, origin + file.url, bytes);

  await withSecondPerson(state, page.viewportSize().width, async ({ bob }) => {
    for (const suffix of ['', '?preview=pdf']) {
      const denied = await bob.context.request.get(origin + file.url + suffix);
      assert.equal(denied.status(), 404);
      assert.equal((await denied.json()).code, 'NOT_FOUND');
    }
    await grant(context, origin, pageId, bob.id, 'view');
    await bob.context.setExtraHTTPHeaders({});
    await bob.page.goto(`${origin}/app/pages/${pageId}`, { waitUntil: 'networkidle' });
    await findPageTwo(await openPreview(bob.page));
  });

  const path = '/p/pdf-attachments';
  const document = await ok(context, origin, 'GET', pagePath);
  await ok(context, origin, 'POST', `/api/publishing/${pageId}`, {
    operationKey: randomUUID(), expectedRevisionId: document.page.revisionId,
    host: new URL(origin).host, slug: 'pdf-attachments',
  });
  const visitor = await context.browser().newContext({ viewport: page.viewportSize() });
  try {
    const checkVisitor = observeBrowser(visitor, origin);
    const published = await visitor.newPage();
    const publicUrl = `${origin}${path}/media/${file.id}`;
    const revision = encodeURIComponent(document.page.revisionId);
    const read = await published.goto(`${origin}${path}?revision=${revision}`);
    assert.equal(read.status(), 200);
    await findPageTwo(await openPreview(published));
    await expect(published.locator(iframe)).toHaveAttribute('src', `${path}/media/${file.id}?revision=${revision}&preview=pdf`);
    await assertRaw(visitor, publicUrl + '?revision=' + revision, bytes);
    await ok(context, origin, 'POST', `/api/publishing/${pageId}`, {
      operationKey: randomUUID(), expectedRevisionId: document.page.revisionId,
      host: new URL(origin).host, slug: 'pdf-attachments', revoke: true,
    });
    for (const suffix of ['', '?preview=pdf']) assert.equal((await visitor.request.get(publicUrl + suffix)).status(), 404);
    checkVisitor();
  } finally {
    await visitor.close();
  }
  checkOwner();
}
