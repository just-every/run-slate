import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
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
  await policyDialog.getByRole('button', { name: 'Save governance' }).click();
  await expect(policyDialog).toBeHidden();
  assert.equal((await api('/api/workspace')).governance.publicPublishing, 'owners');
  assert.equal((await fetch(publicUrl)).status, 200, 'An owner-only rule leaves an existing publication available.');

  await switchIdentity('reader');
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
  await classificationDialog.getByLabel('Classification', { exact: true }).selectOption('confidential');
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
}
