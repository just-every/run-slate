import type { FeatureContext } from '../../app/feature-context';
import { commitOperation, mutationGuard } from '../../app/operations';
import { ApiProblem } from '../../app/problems';
import { pageReadableSql } from '../notifications/creation-access';
import { currentPageTitle } from '../search/visibility';
import { currentSubject, requirePageLevel, requireWorkspaceOwner } from '../sharing/current-access';

interface Recipient {
  pageId: string;
  dueAt: string;
  acknowledgmentRevisionId: string | null;
}

export async function assignRequiredReading(
  ctx: FeatureContext,
  input: { operationKey: string; pageId: string; groupId: string; days: number },
) {
  const { db, actor, now } = ctx;
  return commitOperation(ctx, {
    operationKey: input.operationKey,
    action: 'required-reading.assign',
    request: input,
    authorize: async () => {
      await requireWorkspaceOwner(ctx);
      await requirePageLevel(ctx, input.pageId, 'view');
    },
    prepare: async ({ revisionId: id }) => {
      const group = await db.prepare('SELECT name FROM groups WHERE workspace_id=? AND id=?')
        .bind(actor.workspaceId, input.groupId).first<{ name: string }>();
      if (!group) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');

      const members = await db.prepare(`
        WITH target AS (SELECT ? AS page_id, ? AS workspace_id, ? AS at)
        SELECT m.id, ${pageReadableSql('m', 't.page_id', 't.workspace_id', 't.at')} AS readable
        FROM group_members gm JOIN members m ON m.id=gm.member_id CROSS JOIN target t
        WHERE gm.group_id=? AND m.workspace_id=t.workspace_id AND m.status='active' AND m.member_kind='member'
      `).bind(input.pageId, actor.workspaceId, now, input.groupId).all<{ id: string; readable: number }>();
      if (!members.results.length) throw new ApiProblem(400, 'EMPTY_GROUP', 'Choose a group with active members.');
      if (members.results.some(member => !member.readable)) {
        throw new ApiProblem(409, 'READING_GROUP_ACCESS', 'Share this page with the group before assigning it.');
      }

      const dueAt = new Date(Date.parse(now) + input.days * 86_400_000).toISOString();
      return {
        entity: { id, kind: 'required-reading', revisionId: id },
        value: { id, dueAt },
        statements: [
          db.prepare('INSERT INTO required_reading_assignments(id,workspace_id,page_id,sender_member_id,group_id,group_name,due_at) VALUES (?,?,?,?,?,?,?)')
            .bind(id, actor.workspaceId, input.pageId, actor.id, input.groupId, group.name, dueAt),
          db.prepare('INSERT INTO required_reading_recipients(assignment_id,member_id) SELECT ?,value FROM json_each(?)')
            .bind(id, JSON.stringify(members.results.map(member => member.id))),
          // Inbox items and the roster share the same commit as the assignment.
          db.prepare(`INSERT INTO notifications(id,workspace_id,recipient_member_id,source_page_id,event,detail_json,created_at,audience)
            SELECT 'required-reading:' || assignment_id || ':' || member_id, ?, member_id, ?, 'required-reading',
              json_object('readingAssignmentId', assignment_id), ?, 'direct'
            FROM required_reading_recipients WHERE assignment_id=?`)
            .bind(actor.workspaceId, input.pageId, now, id),
        ],
      };
    },
  });
}

export function readingRecipient(ctx: FeatureContext, id: string) {
  return ctx.db.prepare(`
    SELECT a.page_id AS pageId, a.due_at AS dueAt, r.acknowledgment_revision_id AS acknowledgmentRevisionId
    FROM required_reading_assignments a JOIN required_reading_recipients r ON r.assignment_id=a.id
    JOIN members m ON m.id=r.member_id AND m.workspace_id=a.workspace_id
      AND m.status='active' AND m.member_kind='member'
    WHERE a.workspace_id=? AND a.id=? AND r.member_id=?
  `).bind(ctx.actor.workspaceId, id, ctx.actor.id).first<Recipient>();
}

export async function acknowledgeRequiredReading(ctx: FeatureContext, id: string, operationKey: string) {
  let recipient: Recipient;
  return commitOperation(ctx, {
    operationKey,
    action: 'required-reading.acknowledge',
    request: { id },
    authorize: async () => {
      const row = await readingRecipient(ctx, id);
      if (!row) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
      await requirePageLevel(ctx, row.pageId, 'view');
      recipient = row;
    },
    prepare: async ({ revisionId }) => ({
      entity: { id, kind: 'required-reading', revisionId: recipient.acknowledgmentRevisionId ?? revisionId },
      value: { acknowledged: true },
      noChange: !!recipient.acknowledgmentRevisionId,
      statements: recipient.acknowledgmentRevisionId ? [] : [
        mutationGuard(ctx.db, 'SELECT acknowledgment_revision_id IS NULL FROM required_reading_recipients WHERE assignment_id=? AND member_id=?', [id, ctx.actor.id]),
        ctx.db.prepare('UPDATE required_reading_recipients SET acknowledgment_revision_id=? WHERE assignment_id=? AND member_id=?')
          .bind(revisionId, id, ctx.actor.id),
      ],
    }),
  });
}

export async function resumeRequiredReadingReminders(ctx: FeatureContext, id: string, operationKey: string) {
  const { db, actor } = ctx;
  let paused: boolean;
  return commitOperation(ctx, {
    operationKey,
    action: 'required-reading.resume-reminders',
    request: { id },
    authorize: async () => {
      await requireWorkspaceOwner(ctx);
      const assignment = await db.prepare('SELECT page_id AS pageId, reminders_paused AS paused FROM required_reading_assignments WHERE id=? AND workspace_id=?')
        .bind(id, actor.workspaceId).first<{ pageId: string; paused: number }>();
      if (!assignment) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
      await requirePageLevel(ctx, assignment.pageId, 'view');
      paused = !!assignment.paused;
    },
    prepare: async ({ revisionId }) => ({
      entity: { id, kind: 'required-reading', revisionId },
      value: { remindersPaused: false },
      noChange: !paused,
      statements: paused ? [
        mutationGuard(db, 'SELECT reminders_paused FROM required_reading_assignments WHERE id=? AND workspace_id=?', [id, actor.workspaceId]),
        db.prepare('UPDATE required_reading_assignments SET reminders_paused=0 WHERE id=? AND workspace_id=?')
          .bind(id, actor.workspaceId),
      ] : [],
    }),
  });
}

const reportAuthority = `
  JOIN members viewer ON viewer.id=? AND viewer.workspace_id=a.workspace_id
    AND viewer.status='active' AND viewer.member_kind='member'
    AND (viewer.role='owner' OR viewer.id=a.sender_member_id)
`;

export async function listRequiredReading(ctx: FeatureContext) {
  await currentSubject(ctx);
  const { results } = await ctx.db.prepare(`
    SELECT a.id, a.page_id AS pageId, a.group_name AS groupName, a.due_at AS dueAt,
      a.reminders_paused=1 AND EXISTS (
        SELECT 1 FROM required_reading_recipients r WHERE r.assignment_id=a.id
          AND r.acknowledgment_revision_id IS NULL AND r.reminder_handled=0
      ) AS remindersPaused
    FROM required_reading_assignments a ${reportAuthority}
    WHERE a.workspace_id=? ORDER BY a.due_at DESC,a.id DESC
  `).bind(ctx.actor.id, ctx.actor.workspaceId).all<{ id: string; pageId: string; groupName: string; dueAt: string; remindersPaused: number }>();
  const titles = new Map<string, Promise<string | null>>();
  return { items: await Promise.all(results.map(async ({ pageId, ...assignment }) => {
    let title = titles.get(pageId);
    if (!title) {
      title = currentPageTitle(ctx, pageId).catch(error => {
        if (error instanceof ApiProblem && error.status === 404) return null;
        throw error;
      });
      titles.set(pageId, title);
    }
    return { ...assignment, remindersPaused: !!assignment.remindersPaused, title: await title };
  })) };
}

export async function requiredReadingReport(ctx: FeatureContext, id: string) {
  await currentSubject(ctx);
  const { results } = await ctx.db.prepare(`
    SELECT m.display_name AS name, r.acknowledgment_revision_id IS NOT NULL AS acknowledged
    FROM required_reading_assignments a ${reportAuthority}
    LEFT JOIN required_reading_recipients r ON r.assignment_id=a.id
    LEFT JOIN members m ON m.id=r.member_id AND m.workspace_id=a.workspace_id
    WHERE a.workspace_id=? AND a.id=? ORDER BY m.display_name,m.id
  `).bind(ctx.actor.id, ctx.actor.workspaceId, id).all<{ name: string | null; acknowledged: number }>();
  if (!results.length) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
  return { items: results.flatMap(row => row.name === null ? [] : [{ name: row.name, acknowledged: !!row.acknowledged }]) };
}
