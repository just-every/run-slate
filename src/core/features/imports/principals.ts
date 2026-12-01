import type {PrincipalMapping} from "./principal-mapping";
import type {FeatureContext} from '../../app/feature-context';
import type {NormalizedImport,ImportedGrant} from './types';
/** Core-authorized import-only custody: historical principals never acquire active sessions. */
export function prepareImportPrincipals(ctx:FeatureContext,parsed:NormalizedImport,idFor:(kind:string,id:string)=>string,mappings:PrincipalMapping[]=[]){const statements:D1PreparedStatement[]=[];const members=new Map(parsed.members.map(m=>[m.sourceId,m]));const groups=new Set<string>();for(const item of [...parsed.pages,...parsed.containers])for(const grant of item.grants){if(grant.principalKind==='member'&&!members.has(grant.principalSourceId))members.set(grant.principalSourceId,{sourceId:grant.principalSourceId,sourceIdentityKind:'native',displayName:grant.principalSourceId,status:'inactive-historical'});if(grant.principalKind==='group')groups.add(grant.principalSourceId);}
 for(const [sourceId,member]of members){if(mappings.some(m=>m.kind==='member'&&m.sourceId===sourceId))continue;const id=idFor('member',sourceId);statements.push(ctx.db.prepare("INSERT INTO members (id,workspace_id,email,display_name,initials,role,status,created_at,updated_at) VALUES (?,?,?,?,?,'member','historical',?,?)").bind(id,ctx.actor.workspaceId,`${id}@historical.invalid`,member.displayName,member.displayName.slice(0,2),ctx.now,ctx.now));}
 for(const group of groups)if(!mappings.some(m=>m.kind==='group'&&m.sourceId===group))statements.push(ctx.db.prepare('INSERT INTO groups (id,workspace_id,name,created_at,updated_at,revision_id) VALUES (?,?,?,?,?,?)').bind(idFor('group',group),ctx.actor.workspaceId,`${group} (${idFor('group',group).slice(-6)})`,ctx.now,ctx.now,idFor('group-revision',group)));
 return statements;}
export function prepareImportGrants(ctx:FeatureContext,targetKind:'page'|'container',targetId:string,containerId:string,grants:ImportedGrant[],personal:boolean,idFor:(kind:string,id:string)=>string) {
 const statements:D1PreparedStatement[]=[];
 const table=targetKind==='page'?'page_grants':'container_grants';
 for(const [n,grant] of grants.entries()){
  if(personal&&grant.general)continue;
  const licensed=targetKind==='container'&&grant.general&&grant.principalKind==='workspace';
  const kind=licensed?'workspace':grant.general?'container':grant.principalKind;
  if(kind==='workspace'&&!licensed)continue;
  const principal=licensed?ctx.actor.workspaceId:grant.general?containerId:idFor(kind,grant.principalSourceId);
  statements.push(ctx.db.prepare(`INSERT INTO ${table} (id,${targetKind}_id,principal_kind,principal_id,level,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`).bind(idFor('grant',`${targetId}:${n}:${grant.principalKind}:${grant.principalSourceId}`),targetId,kind,principal,grant.level,grant.expiresAt??null,ctx.now,ctx.now));
 }
 return statements;
}
