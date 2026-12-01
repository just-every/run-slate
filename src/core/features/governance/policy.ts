import type { FeatureContext } from '../../app/feature-context';
import { ApiProblem } from '../../app/problems';
import type { PageAccessContext } from '../sharing/access';
import { canPublishPublicPage } from '../sharing/access';
import { currentSubject } from '../sharing/current-access';

const restrictions = {
  publicPublishing: ['public_publishing_roles', 'PUBLICATION_OWNER_REQUIRED', 'Only workspace owners can publish public links.'],
  readableExport: ['readable_export_roles', 'EXPORT_OWNER_REQUIRED', 'Only workspace owners can export content in this workspace.'],
  guestInvitations: ['guest_invitation_roles', 'GUEST_INVITATION_OWNER_REQUIRED', 'Only workspace owners can invite guests.'],
  aiUse: ['ai_roles', 'AI_OWNER_REQUIRED', 'Only workspace owners can use AI in this workspace.'],
} as const;

export async function requireGovernanceRole(ctx: FeatureContext, capability: keyof typeof restrictions) {
  await currentSubject(ctx);
  const [column, code, message] = restrictions[capability];
  const row = await ctx.db.prepare(`SELECT w.${column} AS roles, m.role, m.member_kind FROM workspaces w
    JOIN members m ON m.workspace_id=w.id WHERE w.id=? AND m.id=?`)
    .bind(ctx.actor.workspaceId, ctx.actor.id).first<{roles: string; role: string; member_kind: string}>();
  if (row?.roles === 'owners' && (row.role !== 'owner' || row.member_kind !== 'member')) {
    throw new ApiProblem(403, code, message);
  }
}

export function requirePublicPagePolicy(access: PageAccessContext) {
  if (access.container.confidentialPublicLinksBlocked) {
    throw new ApiProblem(403, 'CONFIDENTIAL_PUBLICATION_FORBIDDEN', 'This space is Confidential. Its policy blocks public links.');
  }
  if (!canPublishPublicPage(access)) {
    throw new ApiProblem(403, 'PUBLICATION_FORBIDDEN', 'This page or container cannot be published.');
  }
}

export function requireAiPagePolicy(access: PageAccessContext) {
  if (access.container.confidentialAiBlocked) {
    throw new ApiProblem(403, 'CONFIDENTIAL_AI_FORBIDDEN', 'This space is Confidential. Its policy blocks AI use.');
  }
}
