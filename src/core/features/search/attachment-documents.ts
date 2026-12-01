import type { FeatureContext } from '../../app/feature-context';
import type { AttachmentSearchText } from '../media/search-text';
import type { SearchDocument, SearchDocumentSelection } from './documents';

export interface AttachmentRow {
  id: string; pageId: string; title: string; storageKey: string; contentType: string; sizeBytes: number; updatedAt: string;
}

export function prepareAttachments(ctx: FeatureContext, selection: SearchDocumentSelection) {
  return ctx.db.prepare(`WITH requested AS MATERIALIZED (${selection.sql})
    SELECT f.id,f.page_id AS pageId,f.original_name AS title,f.storage_key AS storageKey,
      f.content_type AS contentType,f.size_bytes AS sizeBytes,f.created_at AS updatedAt
    FROM requested j CROSS JOIN searchable_attachment_files f ON f.id=substr(j.key,12)
    WHERE j.key LIKE 'attachment:%' AND f.workspace_id=?`).bind(...selection.bindings, ctx.actor.workspaceId);
}

export function attachmentDocument(file: Pick<AttachmentRow, 'id' | 'pageId' | 'title' | 'updatedAt'>, body: AttachmentSearchText): SearchDocument {
  return {
    kind: 'attachment', id: file.id, pageId: file.pageId, title: file.title.normalize('NFC'),
    ...body,
    updatedAt: file.updatedAt, revisionId: file.id, containerId: null, status: null,
    lifecycle: null, archivedAt: null, trashedAt: null, authorId: null, contributors: [],
  };
}

/** Match the media door's file ID or exact local URL, in the reader's own page revision. */
export function attachmentReferenceSql(published: string) {
  const refersToFile = (type: string, json: string, path: string) => `(
    (${type}='media' AND (json_extract(${json},'${path}.source.fileId')=v.id OR json_extract(${json},'${path}.source.url')='/api/media/'||v.id))
    OR (${type}='link-card' AND json_extract(${json},'${path}.url')='/api/media/'||v.id)
  )`;
  return `CASE WHEN ${published} THEN EXISTS (
    SELECT 1 FROM json_each(r.body_json) b WHERE ${refersToFile("json_extract(b.value,'$.blockType')", 'b.value', '$.content')}
  ) ELSE EXISTS (
    SELECT 1 FROM page_blocks b WHERE b.page_id=v.page_id AND ${refersToFile('b.block_type', 'b.content_json', '$')}
  ) END`;
}
