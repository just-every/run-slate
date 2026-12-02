import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { z } from 'zod';
import seed from '../../../../../seed.json';
import { featureContext, type FeatureContext } from '../../../app/feature-context';
import { commitOperation, mutationGuard, requestHash } from '../../../app/operations';
import { ApiProblem } from '../../../app/problems';
import type { AppEnvironment } from '../../../app/types';
import { personInitials } from '../../../shared/person-identity';
import { createUlid } from '../../../shared/ulid';
import { requireStepUp } from '../../session/step-up';
import { requireWorkspaceOwner } from '../../sharing/current-access';
import { identityRevision } from '../../workspace/revisions';
import { parseCsv, validateCsvTable } from '../csv';
import { ImportError } from '../errors';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 1000;
const emailAddress = z.email().max(254);
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const roleHeader = z.string().regex(/^Role - Confluence - .{1,200}$/);
const siteHeader = z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/);

type Member = { id: string; email: string; status: string; member_kind: string; role: string };
type SourceUser = { row: number; sourceId: string; email: string; name: string; status: string; appRole: string; sourceKey: string };
type Entry = { row: number; sourceId: string; outcome: 'create' | 'active' | 'not-carried'; reason?: string; memberId?: string };

function tally(values: string[]) {
  const result = new Map<string, number>();
  for (const value of values) result.set(value, (result.get(value) ?? 0) + 1);
  return result;
}

function readRoster(text: string, role: string) {
  try {
    const { header, records } = validateCsvTable(parseCsv(text));
    if (!records.length || records.length > MAX_ROWS) throw new ApiProblem(400, 'ROSTER_ROW_LIMIT', 'Supply a roster of 1 to 1,000 users.');
    const columns = ['User ID', 'Email', 'User name', 'User status', role].map(name => header.indexOf(name));
    if (columns.includes(-1) || header.some(name => ['Group name', 'Group id', 'Group membership'].includes(name))) {
      throw new ApiProblem(400, 'ROSTER_COLUMNS_REQUIRED', 'Export Atlassian users with App access enabled, with Group membership disabled, and specify the exact Confluence role column.');
    }
    return records.map((cells, index) => {
      const [sourceId, email, name, status, appRole] = columns.map(column => cells[column]!.trim()) as [string, string, string, string, string];
      return { row: index + 1, sourceId, email: email.toLowerCase(), name, status: status.toLowerCase(), appRole: appRole.toLowerCase() };
    });
  } catch (cause) {
    if (cause instanceof ImportError) throw new ApiProblem(400, cause.code, cause.message);
    throw cause;
  }
}

async function planRoster(ctx: FeatureContext, text: string, role: string, site: string) {
  const source: SourceUser[] = await Promise.all(readRoster(text, role).map(async user => ({
    ...user, sourceKey: await requestHash({ site, id: user.sourceId }),
  })));
  const emailCounts = tally(source.map(user => user.email));
  const idCounts = tally(source.map(user => user.sourceId));
  const [people, prior] = await Promise.all([
    ctx.db.prepare('SELECT id,email,status,member_kind,role FROM members WHERE workspace_id=?').bind(ctx.actor.workspaceId).all<Member>(),
    ctx.db.prepare("SELECT entity_id AS id, json_extract(content_json,'$.confluenceRosterKey') AS source_key FROM core_entity_revisions WHERE workspace_id=? AND entity_kind='member' AND json_type(content_json,'$.confluenceRosterKey')='text'").bind(ctx.actor.workspaceId).all<{ id: string; source_key: string }>(),
  ]);
  const destinationEmails = tally(people.results.map(member => member.email.toLowerCase()));
  const byEmail = new Map(people.results.map(member => [member.email.toLowerCase(), member]));
  const byId = new Map(people.results.map(member => [member.id, member]));
  const previous = new Map(prior.results.map(row => [row.source_key, row.id]));
  const claimed = new Set(prior.results.map(row => row.id));
  const newClaims = new Set<number>();
  let remaining = seed.limits.capacityEstimate.membersPerDeployment - people.results.filter(member => member.status === 'active' && member.member_kind === 'member').length;
  const entries: Entry[] = source.map(user => {
    const entry = { row: user.row, sourceId: user.sourceId };
    const skip = (reason: string): Entry => ({ ...entry, outcome: 'not-carried', reason });
    if (!user.sourceId || user.sourceId.length > 255 || /[\p{Cc}\s]/u.test(user.sourceId)) return { ...skip('invalid-user-id'), sourceId: '' };
    if (idCounts.get(user.sourceId)! > 1) return skip('duplicate-user-id');
    if (user.status !== 'active') return skip('source-user-not-active');
    if (!emailAddress.safeParse(user.email).success || !user.name || user.name.length > 200 || /\p{Cc}/u.test(user.name)) return skip('invalid-email-or-name');
    if (emailCounts.get(user.email)! > 1) return skip('duplicate-email');
    if ((destinationEmails.get(user.email) ?? 0) > 1) return skip('ambiguous-workspace-email');
    const priorId = previous.get(user.sourceKey);
    const existing = byEmail.get(user.email);
    if (priorId && (priorId !== existing?.id || byId.get(priorId)?.status !== 'active')) return skip('previously-imported-member-changed');
    if (existing && (existing.status !== 'active' || existing.member_kind !== 'member')) return skip('existing-membership-conflict');
    if (user.appRole !== 'user' && !(existing?.role === 'owner' && ['admin', 'user, admin', 'admin, user'].includes(user.appRole))) {
      return skip(!user.appRole || user.appRole === 'none' ? 'no-confluence-access' : 'confluence-role-needs-review');
    }
    if (existing) {
      if (!priorId && claimed.has(existing.id)) return skip('member-linked-to-another-source-identity');
      if (!priorId) newClaims.add(user.row);
      return { ...entry, outcome: 'active', memberId: existing.id };
    }
    if (remaining <= 0) return skip('workspace-member-capacity');
    remaining--;
    return { ...entry, outcome: 'create' };
  });
  return { source, entries, newClaims, fingerprint: await requestHash({ site, role, text, entries, newClaims: [...newClaims] }) };
}

function receipt(entries: Entry[], fingerprint: string) {
  return {
    fingerprint,
    counts: {
      input: entries.length,
      toCreate: entries.filter(entry => entry.outcome === 'create').length,
      active: entries.filter(entry => entry.outcome === 'active').length,
      notCarried: entries.filter(entry => entry.outcome === 'not-carried').length,
    },
    entries,
  };
}

export function createConfluenceRosterRoutes() {
  const routes = new Hono<AppEnvironment>();
  routes.use('*', bodyLimit({
    maxSize: MAX_BYTES,
    onError: () => { throw new ApiProblem(413, 'ROSTER_TOO_LARGE', 'The roster CSV limit is 2 MiB.'); },
  }));
  for (const action of ['preview', 'apply'] as const) {
    routes.post(`/${action}`, async c => {
      const ctx = featureContext(c);
      await requireWorkspaceOwner(ctx);
      const role = roleHeader.parse(c.req.header('X-Confluence-Role-Column'));
      const site = siteHeader.parse(c.req.header('X-Confluence-Site'));
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(await c.req.arrayBuffer());
      } catch {
        throw new ApiProblem(400, 'IMPORT_FORMAT_INVALID', 'The roster must be UTF-8 CSV.');
      }
      const plan = await planRoster(ctx, text, role, site);
      const requiresApply = plan.newClaims.size > 0 || plan.entries.some(entry => entry.outcome === 'create');
      if (action === 'preview') return c.json({ ...receipt(plan.entries, plan.fingerprint), requiresApply });

      const fingerprint = fingerprintSchema.parse(c.req.header('X-Import-Fingerprint'));
      await requireStepUp(c, 'credentials:mint', { sendChallenge: false });
      if (plan.fingerprint === fingerprint && !requiresApply) {
        return c.json(receipt(plan.entries, fingerprint));
      }
      const write = featureContext(c);
      const result = await commitOperation(write, {
        operationKey: `confluence-roster:${fingerprint}`,
        action: 'imports.confluence-roster',
        request: { fingerprint, site, role, digest: await requestHash(text) },
        authorize: () => requireWorkspaceOwner(write),
        prepare: async ({ revisionId }) => {
          // Replan after authorization captured the ACL epoch. The commit uses
          // the same epoch, so concurrent membership changes require review.
          const reviewed = await planRoster(write, text, role, site);
          if (reviewed.fingerprint !== fingerprint) {
            throw new ApiProblem(409, 'IMPORT_PREVIEW_CHANGED', 'The roster or workspace membership changed. Preview it again.');
          }
          const statements: D1PreparedStatement[] = [];
          const entries = await Promise.all(reviewed.entries.map(async entry => {
            if (entry.outcome !== 'create' && !reviewed.newClaims.has(entry.row)) return entry;
            const user = reviewed.source[entry.row - 1]!;
            const id = entry.memberId ?? createUlid();
            if (entry.outcome === 'create') {
              statements.push(write.db.prepare("INSERT INTO members (id,workspace_id,email,display_name,initials,role,member_kind,status,created_at,updated_at) VALUES (?,?,?,?,?,'member','member','active',?,?)")
                .bind(id, write.actor.workspaceId, user.email, user.name, personInitials(user.name, user.email), write.now, write.now));
            } else {
              // Binding an existing member writes no membership row to advance the ACL epoch.
              statements.push(mutationGuard(write.db,
                "SELECT NOT EXISTS(SELECT 1 FROM core_entity_revisions WHERE workspace_id=? AND entity_kind='member' AND entity_id=? AND json_type(content_json,'$.confluenceRosterKey')='text')",
                [write.actor.workspaceId, id]));
            }
            statements.push(await identityRevision(write, createUlid(), 'member', id, { confluenceRosterKey: user.sourceKey, status: 'active' }));
            return { ...entry, outcome: 'active' as const, memberId: id };
          }));
          statements.push(await identityRevision(write, revisionId, 'workspace', write.actor.workspaceId, { confluenceRoster: fingerprint, created: reviewed.entries.filter(entry => entry.outcome === 'create').length }));
          const value = receipt(entries, fingerprint);
          return { entity: { id: write.actor.workspaceId, kind: 'workspace', revisionId }, value, statements, detail: value.counts };
        },
      });
      if (plan.fingerprint !== fingerprint && await requestHash(result.value.entries) !== await requestHash(plan.entries)) {
        throw new ApiProblem(409, 'IMPORT_PREVIEW_CHANGED', 'Workspace membership changed since this roster was applied. Preview it again.');
      }
      return c.json(result.value);
    });
  }
  return routes;
}
