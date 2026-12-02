import type { FeatureContext } from '../../app/feature-context';
import type { JsonValue } from '../../shared/api/common';
import type { BlockView } from '../../shared/api/content';
import { createUlid } from '../../shared/ulid';
import { revisionStatement } from '../pages/repository';

export type FirstRunContext = Pick<FeatureContext, 'db' | 'now'> & { actor: Pick<FeatureContext['actor'], 'id' | 'workspaceId'> };
export type StarterBlock = { blockType: 'paragraph' | 'heading'; content: JsonValue };

export async function firstRunPage(ctx: FirstRunContext, containerId: string, title: string, body: StarterBlock[] = []) {
  const { db, actor, now } = ctx;
  const pageId = createUlid(), pageRevision = createUlid();
  const blocks: BlockView[] = body.map((block, index) => {
    const position = String(index).padStart(4, '0');
    return { ...block, id: createUlid(), pageId, parentBlockId: null, treePosition: position, revisionId: pageRevision };
  });
  const properties = { title, icon: null, coverFileId: null, ownerMemberId: actor.id, statusKey: null, labels: [], typeface: 'default', smallText: false, fullWidth: false };
  return { pageId, revisionId: pageRevision, statements: [
    db.prepare("INSERT INTO pages (id,workspace_id,container_id,title,author_member_id,owner_member_id,lifecycle,working_revision_id,published_revision_id,created_at,updated_at,revision_id) VALUES (?,?,?,?,?,?,'live',?,?,?,?,?)").bind(pageId,actor.workspaceId,containerId,title,actor.id,actor.id,pageRevision,pageRevision,now,now,pageRevision),
    db.prepare("INSERT INTO page_grants (id,page_id,principal_kind,principal_id,level,created_at,updated_at) VALUES (?,?,'workspace',?,'view',?,?)").bind(createUlid(),pageId,actor.workspaceId,now,now),
    ...(blocks.length ? [db.prepare(`INSERT INTO page_blocks (id,page_id,block_type,content_json,tree_position,revision_id,created_at,updated_at)
      SELECT json_extract(value,'$.id'),?,json_extract(value,'$.blockType'),json_extract(value,'$.content'),
        json_extract(value,'$.treePosition'),?,?,? FROM json_each(?)`)
      .bind(pageId,pageRevision,now,now,JSON.stringify(blocks))] : []),
    await revisionStatement(ctx,pageId,pageRevision,{blocks,properties},'publish'),
  ] };
}

/** Canonical initial content, shared by a verified owner claim and the local wizard. */
export async function firstRunRecords(ctx: FirstRunContext, input: { containerName: string; pageTitle: string; body?: StarterBlock[] }, revisionId: string) {
  const containerId = createUlid();
  const { db, actor, now } = ctx;
  const page = await firstRunPage(ctx,containerId,input.pageTitle,input.body);
  return { containerId, pageId: page.pageId, statements: [
    db.prepare("INSERT INTO containers (id,workspace_id,name,visibility,created_at,updated_at,revision_id) VALUES (?,?,?,'default',?,?,?)").bind(containerId,actor.workspaceId,input.containerName,now,now,revisionId),
    db.prepare('INSERT INTO container_owners (container_id,member_id,created_at) VALUES (?,?,?)').bind(containerId,actor.id,now),
    db.prepare('INSERT INTO container_members (container_id,member_id,created_at) VALUES (?,?,?)').bind(containerId,actor.id,now),
    db.prepare("INSERT INTO container_grants (id,container_id,principal_kind,principal_id,level,created_at,updated_at) VALUES (?,?,'member',?,'full',?,?)").bind(createUlid(),containerId,actor.id,now,now),
    ...page.statements,
    db.prepare('UPDATE containers SET home_page_id=? WHERE id=?').bind(page.pageId,containerId),
  ] };
}
