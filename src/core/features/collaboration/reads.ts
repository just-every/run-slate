import { personDisplayName, personInitials } from '../../shared/person-identity';
import { ApiProblem } from '../../app/problems';
import { requirePageLevel } from '../sharing/current-access';
import type {FeatureContext} from '../../app/feature-context';
import type {readPage} from '../pages/service';
type Document=Awaited<ReturnType<typeof readPage>>;
interface Presence {id:string;displayName:string;email:string;sessionId:string;cursorJson:string}
export function collaborationReads(ctx:FeatureContext,pageId:string,after=0):D1PreparedStatement[] {
  return [
    ctx.db.prepare('SELECT sequence,revision_id AS revisionId,kind FROM content_events WHERE page_id=? AND sequence>? ORDER BY sequence LIMIT 1000').bind(pageId,after),
    ctx.db.prepare("SELECT m.id,m.display_name AS displayName,m.email,p.session_id AS sessionId,p.cursor_json AS cursorJson FROM content_presence p JOIN members m ON m.id=p.member_id WHERE p.page_id=? AND m.workspace_id=? AND p.expires_at>? AND m.status='active'").bind(pageId,ctx.actor.workspaceId,ctx.now)
  ];
}
export async function collaborationResult(ctx:FeatureContext,document:Document,rows:D1Result[]) {
  const presence = rows[1].results as Presence[];
  const readable = new Set([ctx.actor.id]);
  await Promise.all([...new Set(presence.map(person => person.id))].filter(id => id !== ctx.actor.id).map(async id => {
    try {
      await requirePageLevel({...ctx, actor: {...ctx.actor, id}}, document.page.id, 'view');
      readable.add(id);
    } catch (cause) {
      if (!(cause instanceof ApiProblem) || ![401, 404].includes(cause.status)) throw cause;
    }
  }));
  return {document,events:rows[0].results,presence:presence.filter(person => readable.has(person.id)).map(({cursorJson,email,...person})=>({...person,displayName:personDisplayName(person.displayName,email),initials:personInitials(person.displayName,email),cursor:JSON.parse(cursorJson??'null')}))};
}
