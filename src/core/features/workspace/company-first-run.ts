import type { FirstRunContent } from '@runeditrun/rer/modules/first-run';
import firstRun from '../../../first-run.json';
import { mutationGuard } from '../../app/operations';
import type { RuntimeConfig } from '../../platform/config/runtime';
import { createUlid } from '../../shared/ulid';
import { TENANT } from '../session/native/store';
import { firstRunRecords, type FirstRunContext, type StarterBlock } from './first-run-records';

export const companyContent = (firstRun as { content?: FirstRunContent }).content;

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

function companyPage(name: string, content: FirstRunContent): StarterBlock[] {
  const about = text(content.about, 500), hours = record(content.hours);
  const offers = entries(content.offers, 'description'), people = entries(content.people, 'role');
  const hoursLines = Object.entries(days).flatMap(([key, day]) => {
    const ranges = hours[key];
    if (!Array.isArray(ranges)) return [];
    return [`${day}: ${ranges.map(range => text(range, 11)).join(', ') || 'Closed'}`];
  });
  const contact = ['email', 'phone', 'address'].map(key => text(content[key], 300)).filter(Boolean);
  return [
    paragraph(name),
    ...(about ? [paragraph(about)] : []),
    ...section('Services and offers', offers),
    ...section('Hours', hoursLines),
    ...websiteBlock(content.website),
    ...section('Company contact', contact),
    ...section('Team', people),
  ];
}

export function companyWorkspaceName(content: FirstRunContent, name = 'Slate') {
  return text(content.name, 160) || name;
}

export async function companyFirstRunRecords(ctx: FirstRunContext, content: FirstRunContent, name: string, revision: string) {
  const { db, actor, now } = ctx;
  const welcome = await firstRunRecords(ctx, { containerName: 'General', pageTitle: 'Welcome', body: companyPage(name, content) }, revision);
  const detail = { source: 'company-setup', containerId: welcome.containerId, pageId: welcome.pageId };
  return [
    ...welcome.statements,
    db.prepare(`INSERT INTO activity_entries (id,workspace_id,actor_member_id,feature,action,target_kind,target_id,detail_json,occurred_at)
      VALUES (?,?,?,'workspace','workspace.company-setup','workspace',?,?,?)`)
      .bind(createUlid(), actor.workspaceId, actor.id, actor.workspaceId, JSON.stringify(detail), now),
  ];
}

const untouchedWorkspace = `w.id=${TENANT} AND w.first_run_completed_at IS NULL AND w.name='My workspace'
  AND w.created_at=w.updated_at AND w.description='' AND w.mark=''
  AND w.public_link_access='allowed' AND w.anonymous_access='allowed'
  AND NOT EXISTS (SELECT 1 FROM containers WHERE workspace_id=w.id)
  AND NOT EXISTS (SELECT 1 FROM pages WHERE workspace_id=w.id)`;
const activeSetupOwner = `JOIN members m ON m.workspace_id=w.id AND m.is_setup_owner=1
  AND m.role='owner' AND m.status='active' AND lower(m.email)=lower(?)`;

/** Plan first run for a pristine claim, with the same eligibility check inside the write batch. */
export async function prepareCompanyFirstRun(db: D1Database, config: RuntimeConfig, content: FirstRunContent, ownerId: string) {
  if (!config.setupOwnerEmail) return;
  const row = await db.prepare(`SELECT w.id,w.revision_id,m.id AS owner FROM workspaces w
    ${activeSetupOwner} WHERE ${untouchedWorkspace} AND m.id=?`)
    .bind(config.setupOwnerEmail, ownerId).first<{id:string;revision_id:string;owner:string}>();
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
      ...await companyFirstRunRecords(ctx, content, name, revision),
    ],
  };
}
