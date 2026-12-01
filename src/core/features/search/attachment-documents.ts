import type { FeatureContext } from '../../app/feature-context';
import type { AttachmentSearchText } from '../media/search-text';
import type { SearchDocument, SearchDocumentSelection } from './documents';

import { versionUrl } from '../media/versions';

export interface AttachmentRow {
  id: string; attachmentId: string; version: number; pageId: string; title: string; storageKey: string; contentType: string; sizeBytes: number; updatedAt: string;
}

export function prepareAttachments(ctx: FeatureContext, selection: SearchDocumentSelection) {
  return ctx.db.prepare(`WITH requested AS MATERIALIZED (${selection.sql})
    SELECT f.id,COALESCE(f.attachment_id,f.id) AS attachmentId,f.attachment_version AS version,f.page_id AS pageId,f.original_name AS title,f.storage_key AS storageKey,
      f.content_type AS contentType,f.size_bytes AS sizeBytes,f.created_at AS updatedAt
    FROM requested j CROSS JOIN searchable_attachment_files f ON f.id=substr(j.key,12)
    WHERE j.key LIKE 'attachment:%' AND f.workspace_id=?`).bind(...selection.bindings, ctx.actor.workspaceId);
}

export function attachmentDocument(file: Pick<AttachmentRow, 'id' | 'attachmentId' | 'version' | 'pageId' | 'title' | 'updatedAt'>, body: AttachmentSearchText): SearchDocument {
  return {
    kind: 'attachment', id: file.id, pageId: file.pageId, title: file.title.normalize('NFC'),
    ...body, attachmentHref: versionUrl(file.attachmentId, file.version),
    updatedAt: file.updatedAt, revisionId: file.id, containerId: null, status: null,
    lifecycle: null, archivedAt: null, trashedAt: null, authorId: null, contributors: [],
  };
}

/** Select the same version as the media door for the reader's visible page revision. */
export function attachmentReferenceSql(published: string) {
  const root = 'COALESCE(f.attachment_id,f.id)';
  const url = `('/api/media/'||${root})`;
  const selected = `COALESCE((SELECT value FROM json_each(version_revision.attachment_versions_json) WHERE key=${root}),1)`;
  const refersToFile = (type: string, json: string, content: string) => {
    const fileId = `json_extract(${json},'${content}.source.fileId')`;
    const fileUrl = `json_extract(${json},'${content}.source.url')`;
    return `(
      (${type}='media' AND COALESCE(NULLIF(${fileId},''),${root})=${root}
        AND ((${fileUrl}=${url} AND f.attachment_version=${selected})
          OR ${fileUrl}=${url}||'?version='||f.attachment_version))
      OR (${type}='link-card' AND json_extract(${json},'${content}.url')=${url} AND f.attachment_version=${selected})
    )`;
  };
  return `EXISTS (
    SELECT 1 FROM files f
    LEFT JOIN page_revisions version_revision ON version_revision.page_id=v.page_id
      AND version_revision.id=CASE WHEN ${published} THEN v.published_revision_id ELSE v.working_revision_id END
      AND version_revision.deleted_at IS NULL
    WHERE f.id=v.id AND f.page_id=v.page_id AND f.workspace_id=v.workspace
      AND f.deleted_at IS NULL AND f.attachment_version<=${selected}
      AND CASE WHEN ${published} THEN EXISTS (
        SELECT 1 FROM json_each(r.body_json) b WHERE ${refersToFile("json_extract(b.value,'$.blockType')", 'b.value', '$.content')}
      ) ELSE EXISTS (
        SELECT 1 FROM page_blocks b WHERE b.page_id=v.page_id AND ${refersToFile('b.block_type', 'b.content_json', '$')}
      ) END
  )`;
}
