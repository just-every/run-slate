import type { FeatureContext } from "../../app/feature-context";
import { can, canPublishPublicPage } from "../sharing/access";
import { requirePageLevel, resolveCurrentAccessMany } from "../sharing/current-access";
export async function publishingExposure(ctx: FeatureContext, id: string, host: string) {
  await requirePageLevel(ctx, id, "full");
  const exposure = await ctx.db.prepare(`
    SELECT host, slug, indexable, theme, header_controls_json AS headerControls,
      duplicate_as_template AS duplicateAsTemplate, social_preview_json AS socialPreview,
      published_at AS publishedAt, revoked_at AS revokedAt
    FROM public_exposures WHERE page_id=?
  `).bind(id).first<{
    host: string; slug: string; indexable: number; theme: string; headerControls: string;
    duplicateAsTemplate: number; socialPreview: string; publishedAt: string; revokedAt: string | null;
  }>();
  return {
    host,
    exposure: exposure ? {
      ...exposure,
      indexable: !!exposure.indexable,
      duplicateAsTemplate: !!exposure.duplicateAsTemplate,
      headerControls: JSON.parse(exposure.headerControls),
      socialPreview: JSON.parse(exposure.socialPreview),
    } : null,
  };
}

export async function publishableChildren(ctx: FeatureContext, id: string) {
  const parent = await requirePageLevel(ctx, id, "full");
  if (!canPublishPublicPage(parent.context)) return { items: [] };
  const { results } = await ctx.db.prepare(`
    SELECT p.id AS pageId, p.revision_id AS expectedRevisionId,
      COALESCE(json_extract(r.properties_json, '$.title'), p.title) AS title, e.slug
    FROM pages p
    JOIN page_revisions r ON r.id=p.published_revision_id AND r.page_id=p.id AND r.deleted_at IS NULL
    LEFT JOIN public_exposures e ON e.page_id=p.id
    WHERE p.workspace_id=? AND p.container_id=? AND p.parent_page_id=?
      AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.trashed_at IS NULL AND p.locked_at IS NULL
      AND p.lifecycle IN ('live','live-with-unpublished-changes') AND (e.page_id IS NULL OR e.revoked_at IS NOT NULL)
    ORDER BY title COLLATE NOCASE, p.id
  `).bind(ctx.actor.workspaceId, parent.context.page.containerId, id).all<{
    pageId: string; expectedRevisionId: string; title: string; slug: string | null;
  }>();
  const access = await resolveCurrentAccessMany(ctx, results.map(child => child.pageId));
  const items = results.filter(({ pageId }) => {
    const child = access.get(pageId);
    return child && can(child.decision, "full") && canPublishPublicPage(child.context);
  }).map(child => ({
    ...child,
    slug: child.slug ?? `page-${child.pageId.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 195)}`,
  }));
  return { items };
}
