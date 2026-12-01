import type { FeatureContext } from '../../app/feature-context';
import { publishedImportContainerSql } from '../imports/publication';
import { accessSql, pageAccessLevelSql } from '../search/access-sql';
import { currentSubject } from '../sharing/current-access';
import { knowledgeDigestActions, type KnowledgeDigestAction, type KnowledgeDigestItem } from './knowledge-digest-types';

/** Keep the week's work in the inbox while suppressing individual pages the owner can no longer read. */
export async function knowledgeDigestItems(ctx: FeatureContext, detail: string): Promise<KnowledgeDigestItem[]> {
  const subject = await currentSubject(ctx);
  if (subject.isGuest) return [];
  const acl = accessSql(subject, ctx.now, false);
  const rows = await ctx.db.prepare(`WITH RECURSIVE candidates AS MATERIALIZED (
    SELECT json_extract(value,'$.pageId') AS page_id,json_extract(value,'$.action') AS action
    FROM json_each(?,'$.knowledgeDigest')
  ),${acl.sql},
  readable AS (
    SELECT p.id AS pageId,i.action,${pageAccessLevelSql} AS level,
      CASE WHEN p.published_revision_id<>p.working_revision_id AND ${pageAccessLevelSql}<3
        THEN json_extract(pr.properties_json,'$.title') ELSE p.title END AS title
    FROM candidates i JOIN pages p ON p.id=i.page_id
    JOIN containers_live c ON c.id=p.container_id
    LEFT JOIN page_levels pl ON pl.id=p.id LEFT JOIN page_grants_live g ON g.page_id=p.id
    LEFT JOIN container_levels cl ON cl.id=c.id LEFT JOIN content_archive_locations l ON l.page_id=p.id
    LEFT JOIN page_revisions pr ON pr.id=p.published_revision_id AND pr.page_id=p.id AND pr.deleted_at IS NULL,subject s
    WHERE p.lifecycle IN ('live','live-with-unpublished-changes') AND ${publishedImportContainerSql('c.id')}
  )
  SELECT pageId,action,title FROM readable WHERE level>0 AND title IS NOT NULL ORDER BY action,title,pageId`)
    .bind(detail, ...acl.parameters).all<{ pageId: string; title: string; action: KnowledgeDigestAction }>();
  return rows.results.filter(row => Object.hasOwn(knowledgeDigestActions, row.action)).map(row => ({
    ...row,
    href: `/app/pages/${encodeURIComponent(row.pageId)}${knowledgeDigestActions[row.action].target}`,
  }));
}
