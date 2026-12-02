import type { FirstRunContent } from '@runeditrun/rer/modules/first-run';
import firstRun from '../../../first-run.json';
import type { AppBindings } from '../../app/types';
import { mutationGuard } from '../../app/operations';
import { isLocalOrigin, readRuntimeConfig, type RuntimeConfig } from '../../platform/config/runtime';
import { createUlid } from '../../shared/ulid';
import { TENANT } from '../session/native/store';
import { firstRunPage, firstRunRecords, type FirstRunContext, type StarterBlock } from './first-run-records';

export const companyContent = (firstRun as { content?: FirstRunContent }).content;
export const customerGuideSlug = 'customer-guide';

const days = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const text = (value: unknown, limit?: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const paragraph = (value: string): StarterBlock => ({ blockType: 'paragraph', content: { text: [{ text: value }] } });

function section(title: string, lines: string[]): StarterBlock[] {
  if (!lines.length) return [];
  return [{ blockType: 'heading', content: { level: 2, text: [{ text: title }] } }, ...lines.map(paragraph)];
}

function entries(value: unknown, detailKey: string) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 50).flatMap(item => {
    const entry = record(item), name = text(entry.name, 160), detail = text(entry[detailKey]);
    return name ? [detail ? `${name} — ${detail}` : name] : [];
  });
}

function websiteBlock(value: unknown): StarterBlock[] {
  const website = text(value, 300);
  if (!website) return [];
  const url = URL.parse(website);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('The company website must be an HTTP or HTTPS address without credentials.');
  }
  return [{ blockType: 'paragraph', content: { text: [{ text: 'Company website', link: { href: url.href } }] } }];
}

function companyPages(content: FirstRunContent) {
  const about = text(content.about, 500), hours = record(content.hours);
  const offers = entries(content.offers, 'description'), people = entries(content.people, 'role');
  const hoursLines = Object.entries(days).flatMap(([key, day]) => {
    const ranges = hours[key];
    if (!Array.isArray(ranges)) return [];
    return [`${day}: ${ranges.map(range => text(range, 11)).join(', ') || 'Closed'}`];
  });
  const contact = ['email', 'phone', 'address'].map(key => text(content[key], 300)).filter(Boolean);
  const publicBody = [
    ...(about ? [paragraph(about)] : []),
    ...section('Services and offers', offers),
    ...section('Hours', hoursLines),
    ...websiteBlock(content.website),
  ];
  return { publicBody, staffBody: [...publicBody, ...section('Company contact', contact), ...section('Team', people)] };
}

export function companyWorkspaceName(content: FirstRunContent, name = 'Slate') {
  return text(content.name, 160) || name;
}

export async function companyFirstRunRecords(ctx: FirstRunContext, content: FirstRunContent, name: string, revision: string, host: string) {
  const { db, actor, now } = ctx;
  const { publicBody, staffBody } = companyPages(content);
  const welcome = await firstRunRecords(ctx, { containerName: 'General', pageTitle: 'Welcome', body: [paragraph(name), ...staffBody] }, revision);
  const guide = content.publicGuide === true && publicBody.length
    ? await firstRunPage(ctx, welcome.containerId, `${name} customer guide`, publicBody)
    : null;
  const audit = (feature: string, action: string, kind: string, id: string, detail: object) =>
    db.prepare('INSERT INTO activity_entries (id,workspace_id,actor_member_id,feature,action,target_kind,target_id,detail_json,occurred_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(createUlid(),actor.workspaceId,actor.id,feature,action,kind,id,JSON.stringify({ source: 'company-setup', ...detail }),now);
  const statements = [...welcome.statements,
    audit('workspace','workspace.company-setup','workspace',actor.workspaceId,{ containerId: welcome.containerId, pageId: welcome.pageId }),
  ];
  if (guide) {
    statements.push(...guide.statements,
      db.prepare('INSERT INTO public_exposures (id,page_id,host,slug,published_at) VALUES (?,?,?,?,?)')
        .bind(createUlid(),guide.pageId,host,customerGuideSlug,now),
      db.prepare("INSERT INTO content_events (page_id,revision_id,actor_member_id,kind,detail_json,created_at) VALUES (?,?,?,'company-customer-guide','{}',?)")
        .bind(guide.pageId, guide.revisionId, actor.id, now),
      audit('publishing','publishing.publish','page',guide.pageId,{ slug: customerGuideSlug }),
    );
  }
  return statements;
}

const untouchedWorkspace = `w.id=${TENANT} AND w.first_run_completed_at IS NULL AND w.name='My workspace'
  AND w.created_at=w.updated_at AND w.description='' AND w.mark=''
  AND w.public_link_access='allowed' AND w.anonymous_access='allowed'
  AND NOT EXISTS (SELECT 1 FROM containers WHERE workspace_id=w.id)
  AND NOT EXISTS (SELECT 1 FROM pages WHERE workspace_id=w.id)`;
const activeSetupOwner = `JOIN members m ON m.workspace_id=w.id AND m.is_setup_owner=1
  AND m.role='owner' AND m.status='active' AND lower(m.email)=lower(?)`;

/** Plan first run for a pristine claim, with the same eligibility check inside the write batch. */
export async function prepareCompanyFirstRun(db: D1Database, config: RuntimeConfig, content: FirstRunContent, ownerId: string | null = null) {
  if (!config.setupOwnerEmail || !config.publicPageHost) return;
  const row = await db.prepare(`SELECT w.id,w.revision_id,m.id AS owner FROM workspaces w
    ${activeSetupOwner} WHERE ${untouchedWorkspace} AND (? IS NULL OR m.id=?)`)
    .bind(config.setupOwnerEmail, ownerId, ownerId).first<{id:string;revision_id:string;owner:string}>();
  if (!row) return;
  const now = new Date().toISOString(), revision = createUlid(), name = companyWorkspaceName(content);
  const ctx = { db, now, actor: { workspaceId: row.id, id: row.owner } };
  const guard = `SELECT 1 FROM workspaces w ${activeSetupOwner}
    WHERE w.id=? AND w.revision_id=? AND m.id=? AND ${untouchedWorkspace}`;
  const params = [config.setupOwnerEmail, row.id, row.revision_id, row.owner];
  return {
    stillEligible: () => db.prepare(guard).bind(...params).first(),
    statements: [
      mutationGuard(db, `SELECT EXISTS(${guard})`, params),
      db.prepare('UPDATE workspaces SET name=?, updated_at=?, revision_id=?, first_run_completed_at=? WHERE id=?').bind(name,now,revision,now,row.id),
      ...await companyFirstRunRecords(ctx, content, name, revision, config.publicPageHost),
    ],
  };
}

/** Upgrade an untouched local workspace that an older setup already claimed. Fresh claims use the same plan in their claim transaction. */
export async function applyCompanyFirstRun(env: AppBindings, content: FirstRunContent) {
  if (env.LOCAL_DEVELOPMENT !== 'true' || !env.SETUP_OWNER_EMAIL || !env.APP_URL || !isLocalOrigin(env.APP_URL)) return;
  const plan = await prepareCompanyFirstRun(env.DB, readRuntimeConfig(env, true), content);
  if (!plan) return;
  try {
    await env.DB.batch(plan.statements);
  } catch (cause) {
    if (!String(cause).includes('core_write_guards') || await plan.stillEligible()) throw cause;
  }
}

export async function customerGuideHref(db: D1Database, config: RuntimeConfig): Promise<string | undefined> {
  if (!config.publicPageHost || !config.appUrl) return;
  const host = config.publicPageHost;
  const slug = await db.prepare(`SELECT e.slug FROM public_exposures e
    JOIN pages p ON p.id=e.page_id JOIN containers c ON c.id=p.container_id AND c.workspace_id=p.workspace_id
    JOIN workspaces w ON w.id=p.workspace_id JOIN page_revisions r ON r.id=p.published_revision_id AND r.page_id=p.id
    WHERE e.host=? AND p.workspace_id=${TENANT} AND e.revoked_at IS NULL
      AND (EXISTS (SELECT 1 FROM content_events WHERE page_id=p.id AND kind='company-customer-guide')
        OR EXISTS (SELECT 1 FROM activity_entries WHERE workspace_id=w.id AND target_kind='page' AND target_id=p.id
          AND action='publishing.publish' AND json_extract(detail_json,'$.source')='company-setup'))
      AND p.deleted_at IS NULL AND p.trashed_at IS NULL AND p.archived_at IS NULL
      AND p.lifecycle IN ('live','live-with-unpublished-changes') AND r.deleted_at IS NULL
      AND c.public_link_access='allowed' AND c.anonymous_access='allowed'
      AND w.public_link_access='allowed' AND w.anonymous_access='allowed'`).bind(host).first<string>('slug');
  if (!slug) return;
  const path = `/p/${slug.split('/').map(encodeURIComponent).join('/')}`;
  return host === new URL(config.appUrl).host ? path : `https://${host}${path}`;
}
