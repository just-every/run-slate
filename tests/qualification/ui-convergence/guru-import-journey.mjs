import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { guruCollection } from '../../e2e/imports/fixtures/guru.ts';
import { ok } from './two-people-support.mjs';

export async function guruImportJourney({ page, context, origin, api }) {
  await ok(context, origin, 'POST', '/api/workspace/first-run', {
    operationKey: crypto.randomUUID(), workspaceName: 'Support', containerName: 'Handbook', pageTitle: 'Welcome',
  });
  await page.goto(origin + '/app/settings/portability', { waitUntil: 'networkidle' });
  await page.getByRole('combobox', { name: /^Format/ }).selectOption('guru-collection');
  await expect(page.getByText(/add the Card details and analytics CSV/)).toBeVisible();
  await page.getByLabel('File', { exact: true }).setInputFiles({
    name: 'guru-export.zip', mimeType: 'application/zip', buffer: Buffer.from(guruCollection()),
  });
  const uploaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/imports/stream' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Upload and review', exact: true }).click();
  const response = await uploaded;
  assert.equal(response.status(), 200);
  const { id } = await response.json();

  const importPanel = page.locator('.import-review');
  const mappings = importPanel.getByRole('group', { name: 'Map Guru card owners', exact: true });
  await expect(importPanel.getByText(/Fields retained only in card-manager\.csv.*Times Viewed/)).toBeVisible();
  await mappings.getByRole('combobox').selectOption('browser-reader');
  const apply = importPanel.getByRole('button', { name: 'Apply reviewed import', exact: true });
  await expect(apply).toBeDisabled();
  await importPanel.getByRole('button', { name: 'Review these mappings', exact: true }).click();
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(importPanel.getByRole('heading', { name: 'Import · completed', exact: true })).toBeVisible({ timeout: 60000 });
  await expect(importPanel.getByText('Reviewed owner mappings', { exact: true })).toBeVisible();

  const completed = await api(`/api/imports/${id}`);
  const card = completed.report.created.find(entry => entry.kind === 'page' && entry.label === 'How do I hand off an incident?');
  assert.ok(card);
  const pagePath = `/app/pages/${card.targetId}`;
  const document = await api(`/api/pages/${card.targetId}`);
  assert.equal(document.properties.ownerMemberId, 'browser-reader');
  assert.equal(document.page.pageKind, 'card');

  await page.goto(origin + pagePath + '?detail=details', { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { name: 'Card details', exact: true })).toBeVisible();
  const cardDetails = page.getByRole('region', { name: 'Details', exact: true });
  await expect(cardDetails.locator('dd').first()).toContainText('Morgan Reader');
  await page.goto(origin + pagePath + '?detail=status', { waitUntil: 'networkidle' });
  const statusPanel = page.getByRole('region', { name: 'Page status', exact: true });
  await expect(statusPanel.getByText('Unverified in Slate', { exact: true })).toBeVisible();
  await expect(statusPanel.getByText('Verified in Guru by Casey Source on 2026-09-18', { exact: true })).toBeVisible();
  await expect(statusPanel.getByText('Assigned verifier Taylor Source', { exact: true })).toBeVisible();
  await expect(statusPanel.getByText('Verification interval 30 days', { exact: true })).toBeVisible();
  await expect(statusPanel.getByText('Guru trust state Trusted', { exact: true })).toBeVisible();

  await statusPanel.getByRole('combobox', { name: 'Set page status', exact: true }).selectOption('verified');
  const verify = page.getByRole('dialog', { name: 'Verify this exact revision', exact: true });
  await verify.getByRole('button', { name: 'I reviewed this revision', exact: true }).click();
  await expect(verify).toBeHidden();
  const status = await api(`/api/status/page/${card.targetId}`);
  assert.equal(status.verification.revision_id, document.workingRevisionId);
  assert.equal(status.verification.state, 'current');
  await expect(statusPanel.getByText('Unverified in Slate', { exact: true })).toHaveCount(0);
  await expect(statusPanel.getByText('Verified in Guru by Casey Source on 2026-09-18', { exact: true })).toBeVisible();

  const withoutMetadata = completed.report.created.find(entry => entry.kind === 'page' && entry.label === 'Where are the escalation forms?');
  assert.ok(withoutMetadata);
  await page.goto(`${origin}/app/pages/${withoutMetadata.targetId}?detail=status`, { waitUntil: 'networkidle' });
  await expect(statusPanel.getByText('Unverified in Slate', { exact: true })).toBeVisible();
  await expect(statusPanel.getByText('This card had no source ownership or verification details.', { exact: true })).toBeVisible();
}
