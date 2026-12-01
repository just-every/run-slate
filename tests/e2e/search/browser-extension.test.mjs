import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { signInBrowser } from '../outbox-auth.mjs';
import { applyMigrations, localDevelopmentVars, root, seedAuroraFixture, startEmittedWorker, stop } from '../runtime-harness.mjs';
import { ok } from '../../qualification/ui-convergence/two-people-support.mjs';

const endpoint = '/api/search/extension';
const recordTitle = 'Quasar renewal | Support Desk';
const readableTitle = 'Quasar renewal guide';
const databaseTitle = 'Quasar renewal customer';
const restrictedTitle = 'Quasar restricted playbook';
const bodyMarker = 'External page private body marker';
const fixturePath = '/cases/private-path-marker?customer=private-url-marker';
const edgeExecutable = process.env.SLATE_EXTENSION_EDGE_PATH;
const browserName = edgeExecutable ? 'Microsoft Edge' : 'Chromium';

// The browser reports the toolbar popup as a separate DevTools target outside
// Playwright's tab list. Drive that target after triggering the real action
// so activeTab is granted to the fixture tab by the browser.
async function openAction(cdp, tab, extensionId) {
  await tab.bringToFront();
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const target = targetInfos.find(item => item.url === tab.url());
  assert.ok(target);
  await cdp.send('Extensions.triggerAction', { id: extensionId, targetId: target.targetId });
  let popup;
  await expect.poll(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    popup = targetInfos.find(item => item.url === `chrome-extension://${extensionId}/popup.html`);
    return Boolean(popup);
  }).toBe(true);
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popup.targetId });
  let sequence = 0;
  async function evaluate(fn, argument) {
    const id = ++sequence;
    let listener, timer;
    try {
      const result = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The extension popup did not respond.')), 5000);
        listener = event => {
          if (event.sessionId !== sessionId) return;
          const response = JSON.parse(event.message);
          if (response.id === id) resolve(response);
        };
        cdp.on('Target.receivedMessageFromTarget', listener);
      });
      await cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
        id, method: 'Runtime.evaluate', params: { expression: `(${fn})(${JSON.stringify(argument)})`, returnByValue: true },
      }) });
      const response = await result;
      assert.ok(response.result && !response.result.exceptionDetails, JSON.stringify(response));
      return response.result.result.value;
    } finally {
      clearTimeout(timer);
      cdp.off('Target.receivedMessageFromTarget', listener);
    }
  }
  return {
    evaluate,
    text: selector => evaluate(selector => document.querySelector(selector)?.innerText, selector),
    close: () => cdp.send('Target.closeTarget', { targetId: popup.targetId }),
  };
}

function assertOutboundRequests(log, origin, fixtureOrigin, deniedOrigin, extensionId) {
  const starts = log.events.filter(event => event.type === log.constants.logEventTypes.URL_REQUEST_START_JOB && event.params?.url);
  const activationIndex = starts.findIndex(event => event.params.url === fixtureOrigin + '/before-activation');
  assert.ok(activationIndex >= 0);
  const extensionOrigin = `chrome-extension://${extensionId}`;
  const sent = starts.entries().filter(([, { params }]) => params.initiator === extensionOrigin && !params.url.startsWith(extensionOrigin + '/')).toArray();
  assert.ok(sent.every(([index]) => index > activationIndex), 'Opening the fixture tab sends no request to Slate Search.');
  assert.deepEqual(sent.map(([, { params }]) => [params.method, params.url]), [
    ['GET', origin + endpoint + '/settings'],
    ['GET', origin + endpoint + '/settings'],
    ['GET', origin + endpoint + '/results?' + new URLSearchParams({ title: recordTitle })],
    ['GET', origin + endpoint + '/results?q=Quasar'],
    ['GET', origin + endpoint + '/settings'],
    ['GET', origin + endpoint + '/results?q=Quasar'],
  ]);
  const ids = new Set(sent.map(([, event]) => event.source.id));
  const traffic = log.events.filter(event => ids.has(event.source.id));
  const serialized = JSON.stringify(traffic);
  for (const marker of [bodyMarker, 'private-path-marker', 'private-url-marker', fixtureOrigin, deniedOrigin]) {
    assert.ok(!serialized.includes(marker), `Extension requests disclosed ${marker}`);
  }
  const fixtureOrigins = new Set([fixtureOrigin, deniedOrigin]);
  for (const { params } of starts) {
    if (fixtureOrigins.has(params.initiator)) {
      assert.equal(new URL(params.url).origin, params.initiator, 'Fixture tabs initiate no cross-origin requests.');
    }
  }
}

test(`Downloaded Slate Search runs from the ${browserName} toolbar with native sign-in, private suggestions and readable results`, { timeout: 180_000 }, async () => {
  const artifacts = join(root, '.artifacts');
  await mkdir(artifacts, { recursive: true });
  const state = await mkdtemp(join(artifacts, 'browser-extension-'));
  const logPath = join(state, 'chromium-netlog.json');
  const serveFixture = (req, res) => {
    const html = req.url === fixturePath;
    res.writeHead(html ? 200 : 204, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html ? `<!doctype html><meta charset="utf-8"><title>${recordTitle}</title><p>${bodyMarker}</p>` : undefined);
  };
  const fixture = createServer(serveFixture);
  const deniedFixture = createServer(serveFixture);
  let runtime, context;
  try {
    await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => deniedFixture.listen(0, '127.0.0.1', resolve));
    const fixtureOrigin = `http://localhost:${fixture.address().port}`;
    const deniedOrigin = `http://localhost:${deniedFixture.address().port}`;
    await applyMigrations(state);
    await seedAuroraFixture(state);
    runtime = await startEmittedWorker(state, localDevelopmentVars);
    const origin = runtime.baseUrl;
    context = await chromium.launchPersistentContext(join(state, 'browser'), {
      channel: edgeExecutable ? 'msedge' : 'chromium',
      executablePath: edgeExecutable,
      headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', `--log-net-log=${logPath}`],
    });
    const tab = context.pages()[0];
    await signInBrowser(tab, origin);
    const post = (route, data) => ok(context, origin, 'POST', route, { operationKey: randomUUID(), ...data });
    const get = route => ok(context, origin, 'GET', route);
    const { value: { containerId } } = await post('/api/workspace/first-run', {
      workspaceName: 'Aurora', containerName: 'Handbook', pageTitle: 'Welcome',
    });
    const { value: guide } = await post('/api/pages', { containerId, title: readableTitle });
    const { value: secret } = await post('/api/pages', { containerId, title: restrictedTitle });
    const { member } = await get('/api/session');
    await post('/api/sharing', { targetKind: 'container', targetId: containerId, principalKind: 'workspace', principalId: member.workspaceId, level: 'view' });
    await post('/api/sharing', { targetKind: 'page', targetId: secret.pageId, principalKind: 'member', principalId: member.id, level: 'full' });
    const secretPage = await get('/api/pages/' + secret.pageId);
    await ok(context, origin, 'PUT', '/api/sharing/pages/' + secret.pageId + '/inheritance', {
      operationKey: randomUUID(), expectedRevisionId: secretPage.page.revisionId, restricted: true,
    });
    const guidePage = await get('/api/pages/' + guide.pageId);
    await post('/api/pages/' + guide.pageId + '/open', { revisionId: guidePage.workingRevisionId });
    await post('/api/status/page/' + guide.pageId, {
      expectedRevisionId: guidePage.page.revisionId, statusKey: 'verified', attestRevisionId: guidePage.workingRevisionId,
    });
    const { value: database } = await post('/api/databases', { containerId, title: 'Customers' });
    const { value: record } = await post('/api/databases/' + database.id + '/records', { title: databaseTitle, values: {} });

    await tab.goto(origin + '/app/settings/workspace');
    await tab.getByRole('button', { name: 'Edit allowed sites' }).click();
    await tab.getByLabel('Allowed site origins').fill(fixtureOrigin);
    await tab.getByRole('button', { name: 'Save allowed sites' }).click();
    await expect(tab.getByRole('region', { name: 'Browser extension' }).getByText(fixtureOrigin, { exact: true })).toBeVisible();
    await tab.goto(origin + '/app/search');
    const downloadLink = tab.getByRole('link', { name: 'Download Slate Search' });
    await expect(downloadLink).toBeVisible();
    const download = tab.waitForEvent('download');
    await downloadLink.click();
    const archive = await download;
    const files = unzipSync(new Uint8Array(await readFile(await archive.path())));
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
    assert.equal(manifest.name, `Slate Search — ${new URL(origin).host}`);
    assert.equal(manifest.action.default_title, `Slate Search — ${origin}`);
    assert.equal(new URL(manifest.homepage_url).origin, origin);
    assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*']);
    assert.deepEqual(manifest.permissions, ['activeTab', 'scripting']);
    assert.deepEqual(Object.keys(files).sort(), ['manifest.json', 'popup.css', 'popup.html', 'popup.js']);
    const extensionDir = join(state, 'extension');
    await mkdir(extensionDir);
    await Promise.all(Object.entries(files).map(([name, bytes]) => writeFile(join(extensionDir, name), bytes)));
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: extensionDir });

    await context.clearCookies();
    await tab.goto(fixtureOrigin + fixturePath);
    await expect(tab).toHaveTitle(recordTitle);
    assert.equal(await tab.evaluate(async () => (await fetch('/before-activation')).status), 204);
    const signedOut = await openAction(cdp, tab, id);
    await expect.poll(() => signedOut.text('#connection-status')).toMatch(/Sign in to your workspace/);
    assert.equal(await signedOut.evaluate(() => document.querySelector('#signin').href), origin + '/signin?next=%2Fapp%2Fsearch');
    await signedOut.close();

    await signInBrowser(tab, origin, 'maya@aurora.example');
    await tab.goto(fixtureOrigin + fixturePath);
    const allowed = await openAction(cdp, tab, id);
    await expect.poll(() => allowed.text('#suggestions')).toContain(readableTitle);
    assert.match(await allowed.text('#suggestions'), /Verified/);
    assert.ok(!(await allowed.text('#suggestions')).includes(restrictedTitle));
    const search = async popup => {
      await popup.evaluate(() => {
        document.querySelector('#query').value = 'Quasar';
        document.querySelector('#search button').click();
      });
      await expect.poll(() => popup.text('#search-results')).toContain(databaseTitle);
      assert.deepEqual(await popup.evaluate(() => [...document.querySelectorAll('#search-results a')].map(link => [link.textContent, new URL(link.href).pathname]).sort()), [
        [databaseTitle, `/app/databases/${database.id}/records/${record.pageId}`],
        [readableTitle, `/app/pages/${guide.pageId}`],
      ]);
    };
    await search(allowed);
    await allowed.close();

    await tab.goto(deniedOrigin + fixturePath);
    const denied = await openAction(cdp, tab, id);
    await expect.poll(() => denied.evaluate(() => document.querySelector('#search').hidden)).toBe(false);
    await search(denied);
    assert.equal(await denied.evaluate(() => document.querySelector('#suggestions').hidden), true);
    await denied.close();
    await context.close();
    context = undefined;
    assertOutboundRequests(JSON.parse(await readFile(logPath, 'utf8')), origin, fixtureOrigin, deniedOrigin, id);
  } finally {
    await context?.close();
    if (runtime) await stop(runtime.child);
    if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
    if (deniedFixture.listening) await new Promise(resolve => deniedFixture.close(resolve));
    await rm(state, { recursive: true, force: true });
  }
});
