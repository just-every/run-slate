import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import { env } from 'cloudflare:test';
import { expect, test } from 'vitest';
import type { AppBindings } from '../../src/core/app/types';
import { publicPage } from '../../src/core/features/publishing/service';
import { bootstrapOwner } from '../../src/core/features/workspace/bootstrap';
import { applyCompanyFirstRun, customerGuideHref } from '../../src/core/features/workspace/company-first-run';
import { readRuntimeConfig } from '../../src/core/platform/config/runtime';
import { resetDeployment } from '../e2e/setup/reset-deployment';

const local: AppBindings = {
  ...env,
  APP_URL: 'http://127.0.0.1:8787',
  PUBLIC_PAGE_HOST: '127.0.0.1:8787',
  LOCAL_DEVELOPMENT: 'true',
  MAIL_PROVIDER: 'development',
};
const config = readRuntimeConfig(local, true);
const ownerEmail = config.setupOwnerEmail!;
const company = {
  name: 'Harborlight Bicycle Repair',
  about: 'We repair commuter bicycles.',
  offers: [{ name: 'Commuter tune-up', description: 'Brake and gear checks.' }],
  hours: { tue: ['09:00-17:00'] },
  website: 'https://harborlight.example',
  email: 'hello@harborlight.example',
  people: [{ name: 'Mara Finch', role: 'Workshop lead' }],
  publicGuide: true,
};
const db = local.DB;
const welcome = () => db.prepare("SELECT id FROM pages WHERE title='Welcome'").first<string>('id');
const auditCount = () => db.prepare("SELECT count(*) AS n FROM activity_entries WHERE json_extract(detail_json,'$.source')='company-setup'").first<number>('n');

test('company first run claims a populated native wiki and a separately authorized public guide', async () => {
  expect(await bootstrapOwner(db, config, ownerEmail, undefined, undefined, company)).toBe(true);
  expect(await db.prepare('SELECT name, first_run_completed_at FROM workspaces').first()).toEqual({
    name: company.name, first_run_completed_at: expect.any(String),
  });
  const firstPage = await welcome();
  const blocks = await db.prepare('SELECT content_json FROM page_blocks WHERE page_id=?').bind(firstPage).all();
  expect(JSON.stringify(blocks.results)).toContain('Mara Finch');
  expect(JSON.stringify(blocks.results)).toContain(company.email);
  const guide = await publicPage(db, config.publicPageHost!, 'customer-guide');
  expect(guide.body_json).toContain('Commuter tune-up');
  expect(guide.body_json).toContain('09:00-17:00');
  expect(guide.body_json).not.toContain('Mara Finch');
  expect(guide.body_json).not.toContain(company.email);
  expect(guide.indexable).toBe(0);
  expect(await auditCount()).toBe(2);
  expect(await customerGuideHref(db, config)).toBe('/p/customer-guide');

  await db.prepare("UPDATE containers SET anonymous_access='forbidden'").run();
  expect(await customerGuideHref(db, config)).toBeUndefined();
  await db.prepare("UPDATE containers SET anonymous_access='allowed'").run();
  await db.prepare("UPDATE public_exposures SET revoked_at='2026-12-02'").run();
  await db.prepare("UPDATE pages SET title='Owner edit' WHERE id=?").bind(firstPage).run();
  expect(await bootstrapOwner(db, config, ownerEmail, undefined, undefined, company)).toBe(false);
  await applyCompanyFirstRun(local, { ...company, about: 'Changed answers' });
  expect(await customerGuideHref(db, config)).toBeUndefined();
  expect(await db.prepare('SELECT title FROM pages WHERE id=?').bind(firstPage).first('title')).toBe('Owner edit');
  expect(await auditCount()).toBe(2);
});

test('rer applies company answers once to an untouched local claim and skips demos', async () => {
  await resetDeployment();
  expect(await bootstrapOwner(db, config, ownerEmail)).toBe(true);
  const worker = withFirstRun({ fetch: async (_request: Request, _bindings: AppBindings) => new Response(await welcome()) }, {
    content: { ...company, publicGuide: false }, apply: applyCompanyFirstRun,
  });
  const request = new Request(local.APP_URL!);
  expect(await (await worker.fetch(request, { ...local, RER_DEMO: '1' })).text()).toBe('');
  const firstPage = await (await worker.fetch(request, local)).text();
  expect(firstPage).toBeTruthy();
  expect(await (await worker.fetch(request, local)).text()).toBe(firstPage);
  expect(await db.prepare('SELECT count(*) AS n FROM pages').first('n')).toBe(1);
  expect(await db.prepare('SELECT count(*) AS n FROM rer_first_run').first('n')).toBe(1);
  expect(await auditCount()).toBe(1);
  expect(await customerGuideHref(db, config)).toBeUndefined();
});

test('company setup retains the full offer descriptions and staff roles accepted by rer', async () => {
  await resetDeployment();
  const description = 'Detailed tune-up instructions. '.repeat(30).trim();
  const role = 'Workshop quality and customer care. '.repeat(30).trim();
  const supplied = {
    ...company,
    offers: [{ name: 'Commuter tune-up', description }],
    people: [{ name: 'Mara Finch', role }],
  };
  expect(await bootstrapOwner(db, config, ownerEmail, undefined, undefined, supplied)).toBe(true);
  const guide = await publicPage(db, config.publicPageHost!, 'customer-guide');
  expect(guide.body_json.includes(description)).toBe(true);
  expect(guide.body_json.includes(role)).toBe(false);
  const staff = await db.prepare('SELECT body_json FROM page_revisions WHERE page_id=?').bind(await welcome()).first<string>('body_json');
  expect(staff?.includes(role)).toBe(true);
});

test('the lobby follows the company guide publication and ignores a replacement at its former slug', async () => {
  await resetDeployment();
  expect(await bootstrapOwner(db, config, ownerEmail, undefined, undefined, company)).toBe(true);
  await db.prepare("UPDATE public_exposures SET slug='bicycle-repair' WHERE slug='customer-guide'").run();
  expect(await customerGuideHref(db, config)).toBe('/p/bicycle-repair');

  await db.prepare("UPDATE public_exposures SET revoked_at='2026-12-02' WHERE slug='bicycle-repair'").run();
  await db.prepare("INSERT INTO public_exposures (id,page_id,host,slug,published_at) VALUES ('another-publication',?,?,'customer-guide','2026-12-02')")
    .bind(await welcome(), config.publicPageHost).run();
  expect(await customerGuideHref(db, config)).toBeUndefined();
});
