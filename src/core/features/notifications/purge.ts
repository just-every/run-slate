import type { FeatureContext } from '../../app/feature-context';
import { knowledgeDigestEvent } from './knowledge-digest-types';
/** Content erasure composes this batch: delivery receipts survive, never retained source payload. */
export function discoveryPurgePageStatements(ctx:FeatureContext,pageId:string):D1PreparedStatement[]{return [
 ctx.db.prepare("UPDATE chat_messages SET state='withdraw' WHERE state<>'restricted' AND id IN (SELECT message_id FROM chat_message_sources WHERE page_id=?)").bind(pageId),
 ctx.db.prepare('UPDATE chat_message_sources SET page_id=NULL,actor_member_id=NULL WHERE page_id=?').bind(pageId),
 ctx.db.prepare('DELETE FROM reminders WHERE page_id=?').bind(pageId),
 ctx.db.prepare('DELETE FROM task_origins WHERE page_id=?').bind(pageId),
 ctx.db.prepare("UPDATE chat_deliveries SET state='cancelled',failure='source_erased' WHERE outbox_id IN (SELECT id FROM notification_outbox WHERE page_id=?) AND state='pending'").bind(pageId),
 ctx.db.prepare("UPDATE notification_outbox SET detail_json='{}',page_id=NULL,comment_id=NULL,recipients_json='[]',watched_recipients_json='[]',processed_at=COALESCE(processed_at,?) WHERE page_id=?").bind(ctx.now,pageId),
 ctx.db.prepare('DELETE FROM notifications WHERE source_page_id=?').bind(pageId),
 ctx.db.prepare(`UPDATE notifications SET detail_json=json_set(detail_json,'$.knowledgeDigest',json(
  (SELECT json_group_array(json(item.value)) FROM json_each(detail_json,'$.knowledgeDigest') item WHERE json_extract(item.value,'$.pageId')<>?1)
 )) WHERE workspace_id=?2 AND event=?3 AND EXISTS(
  SELECT 1 FROM json_each(detail_json,'$.knowledgeDigest') item WHERE json_extract(item.value,'$.pageId')=?1
 )`).bind(pageId,ctx.actor.workspaceId,knowledgeDigestEvent),
 ctx.db.prepare('DELETE FROM blog_posts WHERE page_id=?').bind(pageId),ctx.db.prepare('DELETE FROM page_views WHERE page_id=?').bind(pageId),ctx.db.prepare('DELETE FROM watch_edit_sessions WHERE page_id=?').bind(pageId),ctx.db.prepare('DELETE FROM page_watches WHERE page_id=?').bind(pageId),ctx.db.prepare('DELETE FROM page_favourites WHERE page_id=?').bind(pageId),ctx.db.prepare('DELETE FROM recent_pages WHERE page_id=?').bind(pageId),ctx.db.prepare('DELETE FROM search_documents WHERE page_id=?').bind(pageId),
 ];}
