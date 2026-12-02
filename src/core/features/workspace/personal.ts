import {mutationGuard} from '../../app/operations';
import type {FeatureContext} from '../../app/feature-context';
import type {MemberSubject} from '../../shared/knowledge/model';
import {currentSubject} from '../sharing/current-access';
import {createUlid} from '../../shared/ulid';
export function personalContainerStatements(db:D1Database,input:{workspaceId:string;memberId:string;now:string}) {
  return personalContainersForMembers(db,input.workspaceId,[input.memberId],input.now);
}

/** The same private ownership and grants for single admission or an atomic roster. */
export function personalContainersForMembers(db:D1Database,workspace:string,members:string[],now:string) {
  if (!members.length) return [];
  const rows = JSON.stringify(members.map(member => ({
    member, id:createUlid(), revision:createUlid(), grant:createUlid(),
  })));
  return [
    db.prepare(`INSERT INTO containers (id,workspace_id,key,name,visibility,guest_access,public_link_access,anonymous_access,created_at,updated_at,revision_id)
      SELECT value->>'$.id',?,'personal:'||(value->>'$.member'),'Personal','personal','forbidden','forbidden','forbidden',?,?,value->>'$.revision' FROM json_each(?)`)
      .bind(workspace,now,now,rows),
    ...['container_owners','container_members'].map(table => db.prepare(`INSERT INTO ${table} (container_id,member_id,created_at)
      SELECT value->>'$.id',value->>'$.member',? FROM json_each(?)`).bind(now,rows)),
    db.prepare(`INSERT INTO container_grants (id,container_id,principal_kind,principal_id,level,created_at,updated_at)
      SELECT value->>'$.grant',value->>'$.id','member',value->>'$.member','full',?,? FROM json_each(?)`).bind(now,now,rows),
  ];
}
export async function ensurePersonalContainer(ctx:FeatureContext, freshSubject?:MemberSubject) {
  const subject=freshSubject??await currentSubject(ctx);
  // A preview shows exactly the data it copied from live: signing in adds no space of its own.
  if(subject.isGuest||ctx.preview)return;
  const key=`personal:${ctx.actor.id}`;
  const state=await ctx.db.prepare('SELECT EXISTS(SELECT 1 FROM containers WHERE workspace_id=?) AS hasContainers,EXISTS(SELECT 1 FROM containers WHERE workspace_id=? AND key=?) AS hasPersonal')
    .bind(ctx.actor.workspaceId,ctx.actor.workspaceId,key).first<{hasContainers:number;hasPersonal:number}>();
  if(!state!.hasContainers||state!.hasPersonal)return;
  try {
    await ctx.db.batch([
      mutationGuard(ctx.db,"SELECT status='active' AND member_kind='member' FROM members WHERE id=? AND workspace_id=?",[ctx.actor.id,ctx.actor.workspaceId]),
      ...personalContainerStatements(ctx.db,{workspaceId:ctx.actor.workspaceId,memberId:ctx.actor.id,now:ctx.now})
    ]);
  } catch(cause) {
    if(!await ctx.db.prepare('SELECT id FROM containers WHERE workspace_id=? AND key=?').bind(ctx.actor.workspaceId,key).first())throw cause;
  }
}
