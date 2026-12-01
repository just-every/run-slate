import { env } from 'cloudflare:test';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { createApi } from '../../../src/core/app/hono';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';
import { resetDatabase } from '../setup/reset-database';

function guruCollection() {
  const entries = {
    'collection.yaml': 'Tags:\n- Support\n',
    'folders/help.yaml': 'Title: Help desk\nItems:\n- Type: folder\n  ID: escalations\n',
    'folders/escalations.yaml': 'Title: Escalations\nItems:\n- Type: section\n  Title: On call\n  Items:\n  - Type: card\n    ID: handoff\n  - Type: card\n    ID: contact\n',
    'cards/handoff.yaml': 'Title: How do I hand off an incident?\nTags:\n- Support\n',
    'cards/handoff.md': '# Incident handoff\n\nCheck the [contact card](cards/contact) before handing off.',
    'cards/contact.yaml': 'Title: Who is on call?\n',
    'cards/contact.html': '<p>Check the rota. <a href="resources/rota.txt">Rota</a></p>',
    'resources/rota.txt': 'Escalate to the on-call lead.',
    'card-manager.csv': [
      'Title,Card ID,Last Verified,Last Verified By,Verifier,Verification Interval,Collection Name',
      'How do I hand off an incident?,handoff,2026-09-18,Casey Source,Taylor Source,30 days,Support playbook',
      'Who is on call?,contact,2026-10-02,Taylor Source,Taylor Source,90 days,Support playbook',
    ].join('\n'),
  };
  return zipSync(Object.fromEntries(Object.entries(entries).map(([path, value]) => [path, strToU8(value)])));
}

it('IMP-008 — reviews a Guru collection ZIP and verifies a card only on its opened Slate revision', async () => {
  await resetDatabase(env.DB);
  const { workspaceId } = await seedWorkspace();
  const owner = await seedMember(workspaceId, { email: 'owner@guru-import.test', displayName: 'Slate Owner', role: 'owner', isSetupOwner: true });
  const mapped = await seedMember(workspaceId, { email: 'taylor@guru-import.test', displayName: 'Taylor Slate', role: 'member' });
  const foreignWorkspace = await seedWorkspace();
  const foreign = await seedMember(foreignWorkspace.workspaceId, { email: 'outside@guru-import.test', displayName: 'Outside', role: 'owner' });
  const [cookie, mappedCookie] = await Promise.all([sessionFor(owner.memberId), sessionFor(mapped.memberId)]);
  const app = createApi();
  const request = (path: string, body?: unknown, as = cookie, method = body === undefined ? 'GET' : 'POST') =>
    app.request(`https://slate.example/api${path}`, {
      method, headers: { Cookie: as, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
  const json = async (response: Response, status = 200) => {
    const result = await response.json() as any;
    expect(response.status, JSON.stringify(result)).toBe(status);
    return result;
  };
  const call = async (path: string, body?: unknown) => json(await request(path, body));
  const op = () => crypto.randomUUID();
  await call('/status', { operationKey: op(), key: 'verified', label: 'Verified', color: '#228855', requiresVerification: true });

  const archive = guruCollection();
  const upload = await json(await app.request('https://slate.example/api/imports/stream', {
    method: 'POST', headers: {
      Cookie: cookie, 'Content-Type': 'application/octet-stream',
      'X-Import-Metadata': encodeURIComponent(JSON.stringify({
        operationKey: op(), format: 'guru-collection', name: 'guru-export.zip', sizeBytes: archive.byteLength,
      })),
    }, body: archive as Uint8Array<ArrayBuffer>,
  }, env));
  const job = `/imports/${upload.id}`;
  const preview = await call(`${job}/run`, {});
  expect(preview).toMatchObject({
    state: 'preview', format: 'guru-collection',
    report: {
      counts: { containers: 1, pages: 4, files: 1 },
      principals: [{ sourceId: 'Taylor Source', kind: 'member', label: 'Taylor Source' }],
      candidates: { members: expect.arrayContaining([{ id: mapped.memberId, label: 'Taylor Slate' }]) },
      warnings: expect.arrayContaining([expect.objectContaining({ detail: expect.stringContaining('no reviewed Slate member mapping') })]),
    },
  });
  const mappings = (targetId: string) => [{ sourceId: 'Taylor Source', kind: 'member', targetId }];
  const refused = await json(await request(`${job}/preview`, { mappings: mappings(foreign.memberId) }), 409);
  expect(refused.code).toBe('IMPORT_MAPPING_UNAVAILABLE');
  const reviewed = await call(`${job}/preview`, { mappings: mappings(mapped.memberId) });
  const idFor = (title: string) => reviewed.report.wouldCreate.find((entry: { label: string }) => entry.label === title).targetId as string;
  const containerId = idFor('Support playbook');
  const parent = idFor('Help desk');
  const nested = idFor('Escalations');
  const cardId = idFor('How do I hand off an incident?');
  const otherCardId = idFor('Who is on call?');
  expect((await request(`/pages/${cardId}`)).status).toBe(404);
  const staleApply = await json(await request(`${job}/apply`, { fingerprint: preview.report.fingerprint }), 409);
  expect(staleApply.code).toBe('IMPORT_REVIEW_CHANGED');
  let result = await call(`${job}/apply`, { fingerprint: reviewed.report.fingerprint });
  for (let attempt = 0; result.state !== 'completed' && attempt < 30; attempt++) result = await call(`${job}/resume`, {});
  expect(result.state).toBe('completed');
  const original = await request(`${job}/original`);
  expect(original.status).toBe(200);
  expect(new Uint8Array(await original.arrayBuffer())).toEqual(archive);

  const tree = await call(`/pages?containerId=${containerId}`);
  expect(tree.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: parent, parentPageId: null, pageKind: 'page' }),
    expect.objectContaining({ id: nested, parentPageId: parent, pageKind: 'page' }),
    expect.objectContaining({ id: cardId, parentPageId: nested, pageKind: 'card' }),
    expect.objectContaining({ id: otherCardId, parentPageId: nested, pageKind: 'card' }),
  ]));
  const pagePath = `/pages/${cardId}`;
  const statusPath = `/status/page/${cardId}`;
  const card = await call(pagePath);
  expect(card).toMatchObject({
    page: { id: cardId, pageKind: 'card' },
    properties: { ownerMemberId: mapped.memberId, statusKey: null, labels: ['Support'] },
  });
  expect(JSON.stringify(card.blocks)).toContain(`/app/pages/${otherCardId}`);
  const otherCard = await call(`/pages/${otherCardId}`);
  expect(otherCard.properties.ownerMemberId).toBe(mapped.memberId);
  expect(JSON.stringify(otherCard.blocks)).toContain('/api/media/');
  const importedGuru = { verifier: 'Taylor Source', verifiedBy: 'Casey Source', verifiedAt: '2026-09-18', interval: '30 days' };
  expect(await call(statusPath)).toEqual({ verification: null, importedGuru });
  expect(await call(`/status/page/${otherCardId}`)).toMatchObject({ verification: null, importedGuru: { interval: '90 days' } });
  expect((await request(statusPath, undefined, mappedCookie)).status).toBe(404);
  await call('/sharing', {
    operationKey: op(), targetKind: 'page', targetId: cardId,
    principalKind: 'member', principalId: mapped.memberId, level: 'edit',
  });
  const openedByMember = await json(await request(pagePath, undefined, mappedCookie));
  const verify = (attestRevisionId: string) => request(statusPath, {
    operationKey: op(), statusKey: 'verified', expectedRevisionId: openedByMember.page.revisionId, attestRevisionId, expiresInDays: 7,
  }, mappedCookie);
  const unopened = await json(await verify(card.workingRevisionId), 409);
  expect(unopened.code).toBe('REVISION_NOT_OPENED');
  await json(await request(`${pagePath}/open`, { operationKey: op(), revisionId: card.workingRevisionId }, mappedCookie));
  const outdated = await json(await verify(op()), 409);
  expect(outdated.code).toBe('EXACT_REVISION_REQUIRED');
  expect(await call(statusPath)).toEqual({ verification: null, importedGuru });

  const verified = await json(await verify(card.workingRevisionId));
  expect(await call(statusPath)).toMatchObject({
    importedGuru,
    verification: { state: 'current', revision_id: card.workingRevisionId, verified_by_member_id: mapped.memberId },
  });
  await json(await request(pagePath, {
    operationKey: op(), expectedRevisionId: verified.receipt.revisionId, properties: { title: 'Updated incident handoff' },
  }, cookie, 'PATCH'));
  expect(await call(statusPath)).toMatchObject({
    importedGuru,
    verification: { state: 'changed', current: false, revision_id: card.workingRevisionId },
  });
  expect((await call(`/status/page/${otherCardId}`)).verification).toBeNull();
});
