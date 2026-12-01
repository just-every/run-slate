import { z } from 'zod';
import { limits } from '../../../../seed.json';
import type { FeatureContext } from '../../app/feature-context';
import { commitOperation } from '../../app/operations';
import { ApiProblem } from '../../app/problems';
import { notificationStatements } from '../notifications/events';
import { recipientContext } from '../notifications/outbox';
import { requirePageLevel } from './current-access';

const principalId = z.string().min(1).max(128);
export const pageShareInput = z.object({
  operationKey: z.string().min(8).max(160),
  recipients: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('member'), id: principalId }).strict(),
    z.object({ kind: z.literal('group'), id: principalId }).strict(),
    z.object({ kind: z.literal('email'), email: z.string().trim().max(254).email() }).strict(),
  ])).min(1).max(limits.shareRecipientLimit),
  note: z.string().max(limits.shareNoteCharacters).optional(),
}).strict();
type PageShareInput = z.infer<typeof pageShareInput>;

export interface PageShareResult {
  sent: number;
  needsAccess: { id: string; displayName: string }[];
  needsInvitation: string[];
}

export async function sendPageShare(ctx: FeatureContext, pageId: string, input: PageShareInput) {
  return commitOperation(ctx, {
    operationKey: input.operationKey,
    action: 'sharing.send',
    request: { pageId, ...input },
    authorize: async () => {
      const { subject } = await requirePageLevel(ctx, pageId, 'full');
      if (subject.isGuest) throw new ApiProblem(403, 'FORBIDDEN', 'Guests cannot use the workspace sharing directory.');
    },
    prepare: async ({ revisionId }) => {
      const personal = await ctx.db.prepare(`SELECT 1 FROM pages p JOIN containers c ON c.id=p.container_id
        WHERE p.id=? AND p.workspace_id=? AND c.visibility='personal'`).bind(pageId, ctx.actor.workspaceId).first();
      if (personal) throw new ApiProblem(403, 'PERSONAL_PRIVATE', 'A personal container cannot be shared.');

      const memberIds = input.recipients.flatMap(recipient => recipient.kind === 'member' ? [recipient.id] : []);
      const groupIds = input.recipients.flatMap(recipient => recipient.kind === 'group' ? [recipient.id] : []);
      const emails = [...new Set(input.recipients.flatMap(recipient => recipient.kind === 'email' ? [recipient.email.toLowerCase()] : []))];
      const [members, groups] = await Promise.all([
        ctx.db.prepare(`SELECT id, display_name AS displayName, lower(email) AS email FROM members
          WHERE workspace_id=? AND status='active' AND (member_kind<>'guest' OR guest_expires_at IS NULL OR guest_expires_at>?)
          AND (id IN (SELECT value FROM json_each(?)) OR lower(email) IN (SELECT value FROM json_each(?))
            OR id IN (SELECT gm.member_id FROM group_members gm JOIN groups g ON g.id=gm.group_id
              WHERE g.workspace_id=? AND g.id IN (SELECT value FROM json_each(?)))) ORDER BY display_name, id LIMIT ?`)
          .bind(ctx.actor.workspaceId, ctx.now, JSON.stringify(memberIds), JSON.stringify(emails), ctx.actor.workspaceId,
            JSON.stringify(groupIds), limits.shareRecipientLimit + 2)
          .all<{ id: string; displayName: string; email: string }>(),
        ctx.db.prepare('SELECT id FROM groups WHERE workspace_id=? AND id IN (SELECT value FROM json_each(?))')
          .bind(ctx.actor.workspaceId, JSON.stringify(groupIds)).all<{ id: string }>(),
      ]);
      const invitationEmails = emails.filter(email => !members.results.some(member => member.email === email));
      const recipients = members.results.filter(member => member.id !== ctx.actor.id);
      if (recipients.length + invitationEmails.length > limits.shareRecipientLimit) {
        throw new ApiProblem(400, 'SHARE_RECIPIENT_LIMIT', `Choose up to ${limits.shareRecipientLimit} people, including group members.`);
      }
      if (memberIds.some(id => !members.results.some(member => member.id === id))
          || groupIds.some(id => !groups.results.some(group => group.id === id))) {
        throw new ApiProblem(400, 'PRINCIPAL_INVALID', 'A selected recipient is unavailable.');
      }
      const eligible: string[] = [];
      const needsAccess: PageShareResult['needsAccess'] = [];
      for (const { id, displayName } of recipients) {
        const recipient = await recipientContext(ctx, id);
        if (!recipient) continue;
        try {
          await requirePageLevel(recipient, pageId, 'view');
          eligible.push(id);
        } catch (error) {
          if (!(error instanceof ApiProblem) || error.status !== 404) throw error;
          needsAccess.push({ id, displayName });
        }
      }
      const note = input.note?.trim() ?? '';
      const value: PageShareResult = {
        sent: eligible.length,
        needsAccess,
        needsInvitation: invitationEmails,
      };
      return {
        entity: { id: pageId, kind: 'page', revisionId },
        value,
        detail: { shareNote: note },
        statements: notificationStatements(ctx, {
          id: revisionId, event: 'page-shared', pageId, recipientIds: eligible, detail: { shareNote: note },
        }),
      };
    },
  });
}

/** Only the sender can confirm an access offer made by their own share. */
export async function pendingPageShare(ctx: FeatureContext, pageId: string, key: string) {
  const row = await ctx.db.prepare(`
    SELECT a.detail_json AS detail, r.response_json AS response FROM activity_entries a
    JOIN operation_receipts r ON r.workspace_id=a.workspace_id
      AND r.actor_member_id=a.actor_member_id AND r.operation_key=a.operation_key
    WHERE a.workspace_id=? AND a.actor_member_id=? AND a.operation_key=?
      AND a.action='sharing.send' AND a.target_kind='page' AND a.target_id=? AND r.expires_at>?`)
    .bind(ctx.actor.workspaceId, ctx.actor.id, key, pageId, ctx.now)
    .first<{ detail: string; response: string }>();
  if (!row) throw new ApiProblem(404, 'NOT_FOUND', 'The share is unavailable. Send it again to refresh access.');
  const { value, receipt } = JSON.parse(row.response) as { value: PageShareResult; receipt: { revisionId: string } };
  const { shareNote } = JSON.parse(row.detail) as { shareNote: string };
  return { ...value, id: receipt.revisionId, note: shareNote };
}
