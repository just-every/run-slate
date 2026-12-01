import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { openPageAction } from './browser-support.mjs';
import { call, grant, ok } from './two-people-support.mjs';

export async function contentGovernanceJourney({ page, context, origin, api, switchIdentity }) {
  await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Harbor operations', containerName: 'Operations', pageTitle: 'Operations home',
  });
  const space = (await api('/api/containers')).items.find(item => item.name === 'Operations');
  const create = async title => (await ok(context, origin, 'POST', '/api/pages', {
    operationKey: randomUUID(), containerId: space.id, title,
    blocks: [{ id: randomUUID(), blockType: 'paragraph', treePosition: 'a', content: { text: [{ text: 'Governed page body.' }] } }],
  })).value.pageId;
  const publicId = await create('Previously public guide'), memberId = await create('Internal guide');
  await ok(context, origin, 'POST', '/api/sharing', {
    operationKey: randomUUID(), targetKind: 'container', targetId: space.id,
    principalKind: 'member', principalId: 'browser-reader', level: 'full',
  });
  await grant(context, origin, memberId, 'browser-reader', 'full');
  const docPath = id => `/app/pages/${id}`;
  const slug = 'governance-public-guide';
  const document = await api(`/api/pages/${publicId}`);
  await ok(context, origin, 'POST', `/api/publishing/${publicId}`, {
    operationKey: randomUUID(), expectedRevisionId: document.page.revisionId, host: new URL(origin).host, slug,
  });
  const publicUrl = origin + '/p/' + slug;
  const before = await fetch(publicUrl);
  assert.equal(before.status, 200);
  assert.match(await before.text(), /Previously public guide/);

  await page.goto(origin + '/app/settings?section=workspace', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Edit content governance' }).click();
  const policyDialog = page.getByRole('dialog', { name: 'Content governance' });
  await policyDialog.getByLabel('Publish public links').selectOption('owners');
  await policyDialog.getByLabel('Export readable content').selectOption('owners');
  await policyDialog.getByLabel('Create spaces').selectOption('owners');
  await policyDialog.getByLabel('Invite guests').selectOption('owners');
  await policyDialog.getByRole('button', { name: 'Save governance' }).click();
  await expect(policyDialog).toBeHidden();
  assert.equal((await api('/api/governance/workspace')).policy.publicPublishing, 'owners');
  assert.equal((await fetch(publicUrl)).status, 200, 'An owner-only rule leaves an existing publication available.');

  await switchIdentity('reader');
  const spaceDenied = await call(context, origin, 'POST', '/api/containers', {
    operationKey: randomUUID(), name: 'Member space',
  });
  assert.equal(spaceDenied.status, 403);
  assert.match(spaceDenied.body.message, /limited to workspace owners/);
  const guestDenied = await call(context, origin, 'POST', '/api/invitations', {
    operationKey: randomUUID(), kind: 'guest', pageId: memberId, email: 'governance-guest@example.invalid',
  });
  assert.equal(guestDenied.status, 403);
  assert.equal(guestDenied.body.code, 'GUEST_INVITATION_OWNER_REQUIRED');
  await page.goto(origin + docPath(memberId), { waitUntil: 'networkidle' });
  const menu = async name => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await menu('Public access');
  await page.getByRole('button', { name: 'Set up public page' }).click();
  const publicDialog = page.getByRole('dialog', { name: 'Public page settings' });
  await publicDialog.getByLabel('Public address').fill('member-attempt');
  await publicDialog.getByRole('button', { name: 'Save public page' }).click();
  await expect(publicDialog.getByRole('alert')).toContainText('Only workspace owners can publish public links.');
  assert.equal((await fetch(origin + '/p/member-attempt')).status, 404);

  await page.goto(origin + docPath(memberId), { waitUntil: 'networkidle' });
  await menu('Export page');
  const exportDialog = page.getByRole('dialog', { name: 'Export readable content' });
  await exportDialog.getByRole('button', { name: 'Download export' }).click();
  await expect(exportDialog.getByRole('alert')).toContainText('Only workspace owners can export content in this workspace.');

  await switchIdentity('owner');
  const spaceUrl = origin + '/app/containers/' + space.id;
  const settings = async () => {
    await page.goto(spaceUrl, { waitUntil: 'networkidle' });
    await page.getByRole('navigation', { name: 'Space navigation' }).getByRole('button', { name: 'Settings' }).click();
  };
  await settings();
  await page.getByRole('button', { name: 'Edit classification' }).click();
  const classificationDialog = page.getByRole('dialog', { name: 'Space classification' });
  await classificationDialog.getByLabel('Classification').selectOption('confidential');
  await expect(classificationDialog.getByLabel('Allow public links in this Confidential space')).not.toBeChecked();
  await expect(classificationDialog.getByLabel('Allow AI in this Confidential space')).not.toBeChecked();
  await classificationDialog.getByRole('button', { name: 'Save classification' }).click();
  await expect(classificationDialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Classification' })).toContainText('Public links are blocked. AI is blocked.');
  const after = await fetch(publicUrl);
  assert.equal(after.status, 404);
  assert.doesNotMatch(await after.text(), /Previously public guide|Governed page body/);
  assert.ok((await api(`/api/publishing/${publicId}`)).exposure.revokedAt);

  for (const [action, kind, target] of [
    ['workspace.governance', 'workspace', (await api('/api/workspace')).id],
    ['container.governance', 'container', space.id],
  ]) {
    const { items } = await api(`/api/activity?action=${action}`);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0].target, { kind, id: target });
    assert.equal(items[0].actor.displayName, 'Alex Owner');
    assert.ok(items[0].occurredAt);
  }

  await page.goto(origin + '/app/settings?section=activity', { waitUntil: 'networkidle' });
  await expect(page.getByText('Changed workspace governance', { exact: false })).toBeVisible();
  await expect(page.getByText('Changed space classification', { exact: false })).toBeVisible();

  await switchIdentity('reader');
  await settings();
  await expect(page.getByRole('region', { name: 'Classification' })).toContainText('Confidential');
  await expect(page.getByRole('button', { name: 'Edit classification' })).toHaveCount(0);
  const refused = await call(context, origin, 'PUT', `/api/governance/spaces/${space.id}`, {
    operationKey: randomUUID(), expectedRevisionId: (await api(`/api/containers/${space.id}`)).revisionId,
    classification: 'confidential', publicLinksException: true, aiException: true,
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'FORBIDDEN');

  await switchIdentity('owner');
  const publish = id => api(`/api/pages/${id}`).then(doc => call(context, origin, 'POST', `/api/publishing/${id}`, {
    operationKey: randomUUID(), expectedRevisionId: doc.page.revisionId, host: new URL(origin).host, slug: 'owner-exception',
  }));
  const blocked = await publish(memberId);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'CONFIDENTIAL_PUBLICATION_FORBIDDEN');

  const { value: { id: standardSpace } } = await ok(context, origin, 'POST', '/api/containers', {
    operationKey: randomUUID(), name: 'Standard guides', key: 'GUIDES', visibility: 'open',
  });
  const { value: { pageId: movingPage } } = await ok(context, origin, 'POST', '/api/pages', {
    operationKey: randomUUID(), containerId: standardSpace, title: 'Relocated guide',
  });
  const movingDoc = await api(`/api/pages/${movingPage}`);
  const movedUrl = origin + '/p/governance-relocated-guide';
  await ok(context, origin, 'POST', `/api/publishing/${movingPage}`, {
    operationKey: randomUUID(), expectedRevisionId: movingDoc.page.revisionId,
    host: new URL(origin).host, slug: 'governance-relocated-guide',
  });
  assert.equal((await fetch(movedUrl)).status, 200);
  const destination = { containerId: space.id, treePosition: 'z-governance' };
  const preview = await ok(context, origin, 'POST', `/api/pages/${movingPage}/move-preview`, destination);
  await ok(context, origin, 'POST', `/api/pages/${movingPage}/move`, {
    ...destination, operationKey: randomUUID(), expectedRevisionId: movingDoc.page.revisionId,
    accessPreviewHash: preview.accessPreviewHash,
  });
  assert.equal((await fetch(movedUrl)).status, 404);
  assert.ok((await api(`/api/publishing/${movingPage}`)).exposure.revokedAt);

  await settings();
  await page.getByRole('button', { name: 'Edit classification' }).click();
  await classificationDialog.getByLabel('Allow public links in this Confidential space').check();
  await classificationDialog.getByRole('button', { name: 'Save classification' }).click();
  await expect(classificationDialog).toBeHidden();
  assert.equal((await fetch(publicUrl)).status, 404, 'An exception alone does not reactivate revoked links.');
  assert.equal((await fetch(movedUrl)).status, 404, 'An exception does not reactivate links revoked by a move.');
  assert.equal((await publish(memberId)).status, 200);
  assert.equal((await fetch(origin + '/p/owner-exception')).status, 200);
}

export async function confidentialAskJourney({ page, context, origin, api, switchIdentity }) {
  await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: randomUUID(), workspaceName: 'Harbor operations', containerName: 'Operations', pageTitle: 'Operations home',
  });
  const space = (await api('/api/containers')).items.find(item => item.name === 'Operations');
  const { value: { pageId } } = await ok(context, origin, 'POST', '/api/pages', {
    operationKey: randomUUID(), containerId: space.id, title: 'Confidential notes',
  });
  await grant(context, origin, pageId, 'browser-reader', 'view');
  const doc = await api(`/api/pages/${pageId}`);
  await ok(context, origin, 'PUT', `/api/governance/spaces/${space.id}`, {
    operationKey: randomUUID(), expectedRevisionId: space.revisionId,
    classification: 'confidential', publicLinksException: false, aiException: false,
  });

  await switchIdentity('reader');
  await page.goto(`${origin}/app/pages/${pageId}`, { waitUntil: 'networkidle' });
  await openPageAction(page, 'Ask');
  await expect(page.getByText('This space is Confidential. Its policy blocks AI use.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask Slate', exact: true })).toBeDisabled();
  const result = await call(context, origin, 'POST', '/api/ai/ask', {
    operationKey: randomUUID(), pageId, question: 'Summarize the notes',
    refs: [{ kind: 'page', sourceId: pageId, revisionId: doc.publishedRevisionId }],
  });
  assert.equal(result.status, 403);
  assert.equal(result.body.code, 'CONFIDENTIAL_AI_FORBIDDEN');
}
