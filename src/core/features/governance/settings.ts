import type { FeatureContext } from '../../app/feature-context';
import { commitOperation, mutationGuard } from '../../app/operations';
import { ApiProblem } from '../../app/problems';
import type { SpaceGovernance, WorkspaceGovernance } from '../../shared/api/governance';
import { containerRevision } from '../containers/service';
import { publishedImportContainerSql } from '../imports/publication';
import { currentSubject, requireWorkspaceOwner } from '../sharing/current-access';
import { identityRevision } from '../workspace/revisions';

const workspaceGovernanceColumns = `CASE WHEN member_container_creation='allowed' THEN 'members' ELSE 'owners' END AS containerCreation,
  public_publishing_roles AS publicPublishing, readable_export_roles AS readableExport, ai_roles AS aiUse, guest_invitation_roles AS guestInvitations`;

export async function readWorkspaceGovernance(ctx: FeatureContext) {
  await currentSubject(ctx);
  const row = await ctx.db.prepare(`SELECT revision_id AS revisionId, ${workspaceGovernanceColumns} FROM workspaces WHERE id=?`)
    .bind(ctx.actor.workspaceId).first<WorkspaceGovernance & { revisionId: string }>();
  if (!row) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
  const { revisionId, ...policy } = row;
  return { revisionId, policy };
}

interface Edit { operationKey: string; expectedRevisionId: string }

export function updateWorkspaceGovernance(ctx: FeatureContext, input: Edit & WorkspaceGovernance) {
  const { operationKey, expectedRevisionId, ...policy } = input;
  const id = ctx.actor.workspaceId;
  return commitOperation(ctx, {
    operationKey, action: 'workspace.governance', request: input,
    authorize: () => requireWorkspaceOwner(ctx),
    prepare: async ({ revisionId }) => {
      const previous = await ctx.db.prepare(`SELECT ${workspaceGovernanceColumns} FROM workspaces WHERE id=?`).bind(id).first<WorkspaceGovernance>();
      return {
        entity: { id, kind: 'workspace', revisionId }, value: policy, detail: { previous: previous ? { ...previous } : null, policy: { ...policy } },
        statements: [
          mutationGuard(ctx.db, 'SELECT revision_id=? FROM workspaces WHERE id=?', [expectedRevisionId, id]),
          ctx.db.prepare(`UPDATE workspaces SET member_container_creation=?, public_publishing_roles=?, readable_export_roles=?,
            ai_roles=?, guest_invitation_roles=?, updated_at=?, revision_id=? WHERE id=?`)
            .bind(policy.containerCreation === 'members' ? 'allowed' : 'forbidden', policy.publicPublishing,
              policy.readableExport, policy.aiUse, policy.guestInvitations, ctx.now, revisionId, id),
          await identityRevision(ctx, revisionId, 'workspace', id, policy),
        ],
      };
    },
  });
}

export function updateSpaceGovernance(ctx: FeatureContext, id: string, input: Edit & SpaceGovernance) {
  const { operationKey, expectedRevisionId, classification } = input;
  const policy = {
    classification,
    publicLinksException: classification === 'confidential' && input.publicLinksException,
    aiException: classification === 'confidential' && input.aiException,
  };
  return commitOperation(ctx, {
    operationKey, action: 'container.governance', request: { id, ...input },
    authorize: async () => {
      await requireWorkspaceOwner(ctx);
      if (ctx.containerScopeIds && !ctx.containerScopeIds.includes(id)) throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
    },
    prepare: async ({ revisionId }) => {
      const row = await ctx.db.prepare(`SELECT visibility,classification,confidential_public_links,confidential_ai
        FROM containers WHERE id=? AND workspace_id=? AND ${publishedImportContainerSql('containers.id')}`)
        .bind(id, ctx.actor.workspaceId).first<{ visibility: string; classification: string; confidential_public_links: number; confidential_ai: number }>();
      if (!row || row.visibility === 'personal') throw new ApiProblem(404, 'NOT_FOUND', 'Not found.');
      const previous = { classification: row.classification, publicLinksException: !!row.confidential_public_links, aiException: !!row.confidential_ai };
      const statements = [
        mutationGuard(ctx.db, 'SELECT revision_id=? FROM containers WHERE id=? AND workspace_id=?', [expectedRevisionId, id, ctx.actor.workspaceId]),
        ctx.db.prepare(`UPDATE containers SET classification=?, confidential_public_links=?, confidential_ai=?, revision_id=?, updated_at=?
          WHERE id=? AND workspace_id=?`)
          .bind(classification, +policy.publicLinksException, +policy.aiException, revisionId, ctx.now, id, ctx.actor.workspaceId),
        await containerRevision(ctx, id, revisionId, policy),
      ];
      if (classification === 'confidential' && !policy.publicLinksException) {
        statements.push(ctx.db.prepare(`UPDATE public_exposures SET revoked_at=? WHERE revoked_at IS NULL
          AND page_id IN (SELECT id FROM pages WHERE container_id=? AND workspace_id=?)`).bind(ctx.now, id, ctx.actor.workspaceId));
      }
      return { entity: { id, kind: 'container', revisionId }, value: policy, detail: { previous, policy }, statements };
    },
  });
}
