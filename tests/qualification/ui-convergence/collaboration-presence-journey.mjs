import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { inbox, newOutboxLink } from '../../e2e/outbox-auth.mjs';
import { registerActor, useActor } from './journey-api.mjs';
import { blockText, caretAtEnd, grant, ok } from './two-people-support.mjs';

const roster = page => page.locator('.collaborator-list');
const cursor = (page, name) => page.locator('.collaborator-cursor').filter({hasText: name});
const block = (text, index, type = 'paragraph') => ({
  id: randomUUID(), blockType: type, treePosition: String(index).padStart(3, '0'),
  content: {text: [{text}], ...(type === 'heading' ? {level: 2} : {})},
});

async function assertMoves(reader, writer, name, blockId, frames) {
  await caretAtEnd(writer, blockId);
  const marker = cursor(reader, name);
  await expect(marker).toBeVisible();
  await marker.evaluate(element => {
    const before = element.style.left;
    window.presenceMovement = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (element.style.left === before) return;
        observer.disconnect();
        clearTimeout(timeout);
        resolve(Date.now());
      });
      const timeout = setTimeout(() => { observer.disconnect(); resolve(null); }, 3000);
      observer.observe(element, {attributes: true, attributeFilter: ['style']});
    });
  });
  await writer.evaluate(() => {
    window.presenceTyping = new Promise(resolve => {
      document.addEventListener('input', () => resolve(Date.now()), {capture: true, once: true});
    });
  });
  const started = performance.now();
  await writer.keyboard.type('x');
  const [typedAt, movedAt] = await Promise.all([
    writer.evaluate(() => window.presenceTyping),
    reader.evaluate(() => window.presenceMovement),
  ]);
  const elapsed = movedAt === null ? Infinity : movedAt - typedAt;
  assert.ok(elapsed >= 0 && elapsed <= 500, `${name}'s cursor moved in ${elapsed}ms. ` +
    JSON.stringify(frames.slice(-12).map(frame => ({...frame, at: Math.round(frame.at - started)}))));
  await writer.keyboard.press('Shift+ArrowLeft');
  const highlighted = reader.locator('.collaborator-cursors > div').filter({has: marker}).locator('.collaborator-selection');
  // The unsaved final character isn't in the reader's DOM yet. Select a stored
  // character as well, and check that the overlay covers real text.
  await writer.keyboard.press('Shift+ArrowLeft');
  await expect(highlighted.first()).toBeVisible();
  return Math.round(elapsed);
}

export async function collaborationPresenceJourney(state, {alice, bob}) {
  const {context, origin} = state;
  await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Dispatch', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  const email = 'dispatch-reader@test.invalid';
  const before = await inbox(origin);
  await ok(context, origin, 'POST', '/api/invitations', {operationKey: randomUUID(), email, kind: 'member'});
  const invitation = new URL(await newOutboxLink(origin, before));
  const admitted = await fetch(origin + '/api/auth/invitation/accept', {
    method: 'POST', redirect: 'manual', headers: {origin, 'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({token: invitation.searchParams.get('token')}),
  });
  assert.equal(admitted.status, 303);
  const cookie = admitted.headers.get('set-cookie').split(';', 1)[0];
  const third = (await state.api('/api/members')).items.find(member => member.email === email);
  assert.ok(third, 'The third person accepted a native workspace invitation.');
  registerActor(origin, cookie, third.id);
  const reader = await context.browser().newContext({viewport: alice.page.viewportSize()});
  const anonymous = await context.browser().newContext({viewport: alice.page.viewportSize()});

  try {
    await reader.addCookies([{name: 'slate_session', value: cookie.split('=')[1], url: origin}]);
    await useActor(reader, origin);
    const view = await reader.newPage();
    const publicView = await anonymous.newPage();
    const space = (await state.api('/api/containers')).items.find(item => item.name === 'Handbook');
    const title = 'Dispatch handbook';
    const first = block('First editor starts here.', 0);
    const second = block('Second editor starts here.', 1);
    const heading = block('Night shift procedures', 27, 'heading');
    const blocks = [first, second, ...Array.from({length: 25}, (_, index) => block('Day shift dispatch notes', index + 2)),
      heading, ...Array.from({length: 25}, (_, index) => block('Night shift dispatch notes', index + 28))];
    const {value: {pageId}} = await ok(context, origin, 'POST', '/api/pages', {
      operationKey: randomUUID(), containerId: space.id, title, blocks,
    });
    await grant(context, origin, pageId, 'browser-owner', 'full');
    const document = await state.api(`/api/pages/${pageId}`);
    await ok(context, origin, 'PUT', `/api/sharing/pages/${pageId}/inheritance`, {
      operationKey: randomUUID(), expectedRevisionId: document.page.revisionId, restricted: true,
    });
    const editGrant = (await grant(context, origin, pageId, bob.id, 'edit')).value;
    await grant(context, origin, pageId, third.id, 'view');
    const current = await state.api(`/api/pages/${pageId}`);
    const slug = 'dispatch-' + randomUUID();
    await ok(context, origin, 'POST', `/api/publishing/${pageId}`, {
      operationKey: randomUUID(), expectedRevisionId: current.page.revisionId, host: new URL(origin).host, slug,
    });

    const frames = [];
    for (const [name, page] of [[alice.name, alice.page], [bob.name, bob.page], ['reader', view]]) {
      page.on('websocket', socket => {
        if (!new URL(socket.url()).pathname.endsWith('/presence/socket')) return;
        socket.on('framesent', ({payload}) => frames.push({at: performance.now(), name, sent: JSON.parse(payload).cursor}));
        if (name === 'reader') socket.on('framereceived', ({payload}) => {
          frames.push({at: performance.now(), received: JSON.parse(payload).collaborators.map(person => [person.displayName, person.cursor])});
        });
      });
    }
    await Promise.all([alice.page, bob.page, view].map(page => page.goto(`${origin}/app/pages/${pageId}`)));
    await expect(roster(view).getByRole('button', {name: `Follow ${alice.name}, viewing`})).toBeVisible();
    await expect(roster(view).getByRole('button', {name: `Follow ${bob.name}, viewing`})).toBeVisible();
    await expect(roster(alice.page)).toContainText(third.displayName || third.email.split('@')[0]);
    await expect(view.locator('.collaborator-avatar')).toHaveCount(3);
    const colors = await view.locator('.collaborator-avatar').evaluateAll(items => items.map(item => getComputedStyle(item).backgroundColor));
    assert.ok(new Set(colors).size >= 2, 'Collaborators are identified by color as well as name.');

    const aliceMs = await assertMoves(view, alice.page, alice.name, first.id, frames);
    const bobMs = await assertMoves(view, bob.page, bob.name, second.id, frames);
    await expect(cursor(view, alice.name)).toBeVisible();
    await expect(cursor(view, bob.name)).toBeVisible();
    await expect(roster(view).getByRole('button', {name: `Follow ${bob.name}, editing`})).toBeVisible();
    console.log(`COLLAB-002 cursor movement ms: ${alice.name} ${aliceMs}, ${bob.name} ${bobMs}`);

    const destination = blockText(view, heading.id);
    await expect(destination).not.toBeInViewport();
    await roster(view).getByRole('button', {name: `Follow ${bob.name}, editing`}).click();
    await expect(view.getByRole('button', {name: `Stop following ${bob.name}`, exact: true})).toBeVisible();
    await blockText(bob.page, heading.id).evaluate(element => {
      window.scrollBy({top: element.getBoundingClientRect().top - window.innerHeight / 3});
    });
    await expect(destination).toBeInViewport();
    await view.getByRole('button', {name: `Stop following ${bob.name}`, exact: true}).click();
    await expect(view.getByRole('button', {name: `Stop following ${bob.name}`, exact: true})).toHaveCount(0);

    // Move the observer's wall clock while keeping the Worker and all activity timestamps real.
    await view.clock.setFixedTime(new Date(Date.now() + 5 * 60 * 1000 + 2000));
    await expect(roster(view).getByRole('button', {name: `Follow ${bob.name}, idle`})).toBeAttached();
    const publicSockets = [];
    publicView.on('websocket', socket => publicSockets.push(new URL(socket.url()).pathname));
    assert.equal((await publicView.goto(`${origin}/p/${slug}`)).status(), 200);
    await expect(publicView.getByRole('heading', {name: title})).toBeVisible();
    await expect(publicView.locator('.collaborator-list, .collaborator-cursor, .collaborator-selection')).toHaveCount(0);
    assert.deepEqual(publicSockets, []);
    const route = `${origin}/api/collaboration/${pageId}/presence/socket`;
    assert.equal((await anonymous.request.get(route, {headers: {upgrade: 'websocket'}})).status(), 401);

    await grant(context, origin, pageId, bob.id, 'edit', {id: editGrant.id, revoke: true});
    await expect(roster(view)).not.toContainText(bob.name);
    await expect(cursor(view, bob.name)).toHaveCount(0);
    assert.equal((await bob.context.request.get(route, {headers: {upgrade: 'websocket'}})).status(), 404);
  } finally {
    await anonymous.close();
    await reader.close();
  }
}
