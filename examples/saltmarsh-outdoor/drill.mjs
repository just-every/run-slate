import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { unzipSync } from 'fflate';

const workspaceName = 'Saltmarsh Outdoor Co.';
const warehouseName = 'Freeport warehouse';
const databaseTitle = 'Returns intake';
const customerTitle = 'Saltmarsh Outdoor Co. shipping and returns';
const handoffTitle = 'Receiving shift handoff';
const privateTitle = 'Receiving cost and condition log';
const recordTitle = 'Rain shell zipper inspection';
const fieldName = 'Inspection station';
const station = 'Breakwater';
const customerCopy = [
  'We pack every order at our small warehouse in Freeport, Maine. In-stock gear ships in two business days, Monday through Friday.',
  'Start a return within 30 days of delivery. Reply to your order confirmation with your order number and the item you are sending back. We will send packing instructions before you ship it.',
];
const publicPath = '/p/saltmarsh-returns';
const cover = await readFile(new URL('./coastal-cover.png', import.meta.url));
const mode = process.argv[2];
assert.ok(['seed', 'check', 'restored'].includes(mode), 'Use seed, check or restored.');
const { APP_URL: appUrl } = parseEnv(await readFile('.dev.vars', 'utf8'));
const origin = new URL(appUrl);
assert.ok(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname),
  'This drill requires rer dev on an exact HTTP loopback origin.');
const { RER_DEV_KEY: devKey } = parseEnv(await readFile('.rer/local/dev-key.env', 'utf8'));
assert.ok(devKey, 'Start rer dev to prepare the private local identity.');

async function enter(context, as, status = 303) {
  const exchange = await context.request.post('/__dev/key', { data: { key: devKey } });
  assert.equal(exchange.status(), 204, 'The checkout dev key must be accepted.');
  const result = await context.request.get('/auth/dev/enter?as=' + as, { maxRedirects: 0 });
  assert.equal(result.status(), status, 'Local sign-in status for ' + as);
}

async function call(context, path, method = 'GET', data, status) {
  const response = await context.request.fetch(path, { method, data, maxRedirects: 0 });
  if (status !== undefined) assert.equal(response.status(), status, method + ' ' + path);
  else if (!response.ok()) {
    const problem = await response.json().catch(() => ({}));
    const code = problem.code ?? problem.error?.code ?? '';
    throw Error(method + ' ' + path + ' failed with HTTP ' + response.status()
      + (/^[A-Z_]+$/.test(code) ? ' ' + code : ''));
  }
  return response;
}

const read = async (context, path) => (await call(context, path)).json();
const change = async (context, path, data, method = 'POST') =>
  (await (await call(context, path, method, { operationKey: randomUUID(), ...data })).json()).value;
const paragraphs = lines => lines.map((text, i) => ({
  id: randomUUID(), blockType: 'paragraph', treePosition: String(i + 1), content: { text: [{ text }] },
}));

function named(items, key, value) {
  const matches = items.filter(item => item[key] === value);
  assert.equal(matches.length, 1, 'Expected exactly one ' + value);
  return matches[0];
}

async function seed(owner, guest) {
  assert.equal((await read(owner, '/api/workspace/first-run')).canComplete, true,
    'Start with a new owner installation before completing the setup screen.');
  const first = await change(owner, '/api/workspace/first-run', {
    displayName: 'Rowan Pike', workspaceName, containerName: 'Customer help', pageTitle: customerTitle,
  });
  const { revisionId, name, mark, guestAccess, publicLinkAccess, anonymousAccess, policies } =
    await read(owner, '/api/workspace');
  await change(owner, '/api/workspace', {
    expectedRevisionId: revisionId, name, mark, guestAccess, publicLinkAccess, anonymousAccess,
    description: 'Outdoor gear, packed in Freeport, Maine.',
    policies: { ...policies, 'page.public-access.v1': 'link' },
  }, 'PUT');

  const customerRoute = '/api/pages/' + first.pageId;
  await change(owner, customerRoute + '/blocks', {
    expectedRevisionId: (await read(owner, customerRoute)).page.revisionId,
    blocks: paragraphs(customerCopy),
  }, 'PUT');
  const image = await owner.request.post('/api/media', {
    multipart: {
      operationKey: randomUUID(), pageId: first.pageId,
      file: { name: 'saltmarsh-coastal-cover.png', mimeType: 'image/png', buffer: cover },
    },
  });
  assert.equal(image.status(), 200, 'Upload the Saltmarsh cover');
  const fileId = (await image.json()).value.id;
  await change(owner, customerRoute, {
    expectedRevisionId: (await read(owner, customerRoute)).page.revisionId,
    properties: { coverFileId: fileId },
  }, 'PATCH');
  await change(owner, '/api/publishing/' + first.pageId, {
    expectedRevisionId: (await read(owner, customerRoute)).page.revisionId,
    host: origin.host, slug: publicPath.slice(3), indexable: false, headerControls: [], theme: 'light',
  });

  const warehouse = await change(owner, '/api/containers', { name: warehouseName, visibility: 'private' });
  const makePage = (title, text) => change(owner, '/api/pages', {
    containerId: warehouse.id, title, blocks: paragraphs([text]),
  });
  const handoff = await makePage(handoffTitle, 'Receiving team: keep wet cartons on the dry rack and alert the shift lead before opening.');
  await makePage(privateTitle, 'Receiving team leads review supplier reimbursements every Friday.');
  const database = await change(owner, '/api/databases', { containerId: warehouse.id, title: databaseTitle });
  const route = '/api/databases/' + database.id;
  const field = { id: randomUUID(), name: fieldName, type: 'text', config: {}, position: 0 };
  const fieldSaved = await change(owner, route + '/fields', { expectedRevisionId: database.revisionId, field });
  await change(owner, route + '/views', {
    expectedRevisionId: fieldSaved.revisionId,
    view: { id: randomUUID(), name: 'Inspection queue', layout: 'table', filters: [], sorts: [], groups: [],
      calculations: {}, display: { visibleFieldIds: [field.id] }, position: 0 },
  });
  await change(owner, route + '/records', { title: recordTitle, values: { [field.id]: station } });

  await enter(guest, 'guest');
  const reader = await read(guest, '/api/members/current');
  assert.equal(reader.memberKind, 'guest');
  await change(owner, '/api/sharing', {
    targetKind: 'page', targetId: handoff.pageId, principalKind: 'member', principalId: reader.id, level: 'view',
  });
}

const has = (items, id) => items.some(item => item.id === id);
const search = (context, query) => read(context, '/api/search?q=' + encodeURIComponent(query));

async function check(owner, guest) {
  const workspace = await read(owner, '/api/workspace');
  assert.equal(workspace.name, workspaceName);
  assert.equal(workspace.policies['page.public-access.v1'], 'link');
  const pages = (await read(owner, '/api/pages')).items;
  const customer = named(pages, 'title', customerTitle);
  const handoff = named(pages, 'title', handoffTitle);
  const privatePage = named(pages, 'title', privateTitle);
  const database = named((await read(owner, '/api/databases')).items, 'title', databaseTitle);
  const base = '/api/databases/' + database.id;
  const structure = await read(owner, base);
  const field = named(structure.fields, 'name', fieldName);
  const view = named(structure.views, 'name', 'Inspection queue');
  const record = named((await read(owner, base + '/views/' + view.id)).records, 'title', recordTitle);
  assert.equal(record.values[field.id], station);
  assert.ok(has((await search(owner, station)).items, record.pageId), 'Search finds a term present only in the field.');

  const table = await owner.newPage();
  // A cold Vite start compiles this route on demand. Allow the client modules
  // to load before using the download button in the server-rendered table.
  await table.goto('/app/databases/' + database.id, { waitUntil: 'networkidle', timeout: 90000 });
  const row = table.getByRole('row').filter({ has: table.getByRole('link', { name: recordTitle, exact: true }) });
  await expect(row.getByRole('textbox', { name: fieldName, exact: true })).toHaveValue(station, { timeout: 90000 });
  const [download] = await Promise.all([
    table.waitForEvent('download'),
    table.getByRole('button', { name: 'Export view CSV', exact: true }).click(),
  ]);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), '"Name","Inspection station"\r\n"Rain shell zipper inspection","Breakwater"\r\n');
  await table.close();

  const readable = await call(owner, '/api/exports/readable', 'POST', {
    scope: 'workspace', id: workspace.id, format: 'markdown', includeComments: true,
  });
  const entries = unzipSync(await readable.body());
  assert.ok(Buffer.from(entries['pages/' + customer.id + '.md']).includes(customerCopy[0]));
  assert.ok(Buffer.from(entries['records/' + record.pageId + '.csv']).includes(station));

  const page = await read(owner, '/api/pages/' + customer.id);
  const fileId = page.properties.coverFileId;
  const manifest = JSON.parse(Buffer.from(entries['slate-readable.json']).toString());
  const archivedFile = named(manifest.media, 'id', fileId);
  assert.equal(archivedFile.pageId, customer.id);
  assert.ok(Buffer.from(entries[archivedFile.entry]).equals(cover), 'The readable archive contains the original cover bytes.');
  assert.equal(named(manifest.records, 'pageId', record.pageId).values[field.id], station);
  const file = await call(owner, '/api/media/' + fileId);
  assert.ok((await file.body()).equals(cover), 'The private media download matches the original bytes.');
  const exposure = (await read(owner, '/api/publishing/' + customer.id)).exposure;
  assert.equal(exposure.slug, publicPath.slice(3));
  if (mode === 'restored') {
    assert.ok(exposure.revokedAt, 'The restored exposure was revoked regardless of the destination host.');
    await call(guest, publicPath, 'GET', undefined, 404);
    await enter(guest, 'guest', 403);
    await call(guest, '/api/session', 'GET', undefined, 401);
    return;
  }

  assert.equal(exposure.indexable, false);
  const publicPage = await call(guest, publicPath);
  assert.equal(publicPage.headers()['x-robots-tag'], 'noindex,nofollow');
  assert.equal(publicPage.headers()['set-cookie'], undefined);
  const html = await publicPage.text();
  assert.ok(html.includes('<meta name="robots" content="noindex,nofollow">'));
  for (const copy of [customerTitle, ...customerCopy]) assert.ok(html.includes(copy));
  const publicCover = await call(guest, publicPath + '/media/' + fileId + '?display=cover');
  assert.ok((await publicCover.body()).equals(cover), 'Anonymous customer cover matches the original bytes.');
  await enter(guest, 'guest');
  assert.equal((await read(guest, '/api/members/current')).memberKind, 'guest');
  const handoffRoute = '/api/pages/' + handoff.id;
  const document = await read(guest, handoffRoute);
  assert.equal(document.page.title, handoffTitle);
  assert.equal(document.permissions.level, 'view');
  await call(guest, handoffRoute, 'PATCH', {
    operationKey: randomUUID(), expectedRevisionId: document.page.revisionId, properties: { title: 'Unauthorized edit' },
  }, 404);
  await call(guest, '/api/pages/' + privatePage.id, 'GET', undefined, 404);
  await call(guest, base, 'GET', undefined, 404);
  await call(guest, '/api/exports/jobs/workspace', 'POST', { operationKey: randomUUID() }, 403);
  assert.ok(has((await search(guest, 'receiving')).items, handoff.id));
  assert.ok(!has((await search(guest, 'receiving')).items, privatePage.id));
  assert.ok(!has((await search(guest, station)).items, record.pageId));
  const handoffExport = await call(guest, '/api/exports/readable', 'POST', {
    scope: 'page', id: handoff.id, format: 'markdown',
  });
  const handoffFiles = unzipSync(await handoffExport.body());
  assert.ok(handoffFiles['pages/' + handoff.id + '.md']);
  assert.ok(!handoffFiles['pages/' + privatePage.id + '.md']);
  await call(guest, '/api/exports/readable', 'POST', {
    scope: 'page', id: privatePage.id, format: 'markdown',
  }, 404);
}

const browser = await chromium.launch();
try {
  const options = { baseURL: origin.origin, extraHTTPHeaders: { Origin: origin.origin } };
  const owner = await browser.newContext(options);
  const guest = await browser.newContext(options);
  await enter(owner, 'owner');
  if (mode === 'seed') await seed(owner, guest);
  // Use a new cookie jar for anonymous checks after the seed creates the guest.
  await guest.clearCookies();
  await check(owner, guest);
  console.log('Saltmarsh ' + mode + ' passed.');
} finally {
  await browser.close();
}
