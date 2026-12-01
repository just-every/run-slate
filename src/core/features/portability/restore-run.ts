import {nativeRestoreCheckpoint,restoreCheckpointStatements} from './checkpoint';
import {retainedImportObjectKeys,importRestoreTriggers} from '../imports/storage-inventory';
import type {FeatureContext} from '../../app/feature-context';
import {ApiProblem} from '../../app/problems';
import {mutationGuard,requestHash} from '../../app/operations';
import {requireWorkspaceOwner} from '../sharing/current-access';
import {prepareSearchRestoreStatements} from '../search/restore-index';
import {attachmentSearchTextFromBytes} from '../media/search-text';
import {restoredRow,memberAccess} from './rows';
import {byteHash} from './archive';
import {prepareRestore,emptyTargetSelects,requireEmptyRestoreTarget,bootstrapCustodyTables} from './restore-plan';
import {putTracked,claimGuard,identityGuard,aclGuard,clock,type PortabilityJob} from './jobs-store';
export async function runWorkspaceRestore(ctx:FeatureContext,job:PortabilityJob){
 const source=await ctx.files.get(job.source_archive_key!);
 if(!source)throw new ApiProblem(409,'MISSING_RESTORE_SOURCE','The staged archive is unavailable.');
 const bytes=new Uint8Array(await source.arrayBuffer());
 if(await requestHash({kind:'restore',archive:await byteHash(bytes)})!==job.request_hash)throw new ApiProblem(409,'STAGED_ARCHIVE_CHANGED','The staged archive no longer matches the admitted request.');
 const {owner,manifest,entries,columns,carried,restoredOwner}=await prepareRestore(ctx,bytes);
 const keys=new Map<string,string>(),importKeys=retainedImportObjectKeys(manifest.tables);
 const importTriggers=await importRestoreTriggers(ctx.db);
 for(const blob of manifest.blobs){const key=importKeys.has(blob.key)?blob.key:`federation/restore/${job.planned_restore_id}/${blob.entry}`;await putTracked(ctx,job,key,entries[blob.entry]!,()=>requireEmptyRestoreTarget(ctx));keys.set(blob.key,key);}
 await requireWorkspaceOwner(ctx);
 const now=clock(),counts=Object.fromEntries(Object.keys(manifest.tables).map(name=>[name,0]));
 const checkpointWrites=await restoreCheckpointStatements(ctx.db,ctx.files,manifest.checkpoint);
 const checkpoint=await nativeRestoreCheckpoint(ctx.db,manifest.checkpoint);
 const statements=[mutationGuard(ctx.db,checkpoint.select,checkpoint.values),ctx.db.prepare('PRAGMA defer_foreign_keys=ON'),claimGuard(ctx,job),identityGuard(ctx),aclGuard(ctx),
  mutationGuard(ctx.db,'SELECT is_setup_owner=1 AND email=? FROM members WHERE id=?',[owner.email,ctx.actor.id]),
  ...emptyTargetSelects.map(sql=>mutationGuard(ctx.db,sql,[])),
  // Discard the bootstrap's custody in the same transaction that replaces the workspace.
  ...importTriggers.before,ctx.db.prepare('DELETE FROM import_native_epoch'),
  ...bootstrapCustodyTables.map(name=>ctx.db.prepare(`DELETE FROM "${name}"`))];
 const removed=new Set(manifest.tables.members?.filter(member=>member.status==='removed').map(member=>member.id));
 const droppedAccess:Record<string,number>={};
 let pausedSchedules=0;
 for(const name of Object.keys(manifest.tables))for(const original of manifest.tables[name]!){
  if(removed.has(memberAccess[name]?.(original) as string)){
   droppedAccess[name]=(droppedAccess[name]??0)+1;
   continue;
  }
  // Columns an earlier archive lacks are left to their declared defaults.
  const row=restoredRow(name,original,owner.email,now,keys),names=columns[name]!.filter(column=>carried[name]!.includes(column)||Object.hasOwn(row,column));
  if(name==='database_record_templates'&&original.paused_at==null&&row.paused_at!=null)pausedSchedules++;
  counts[name]=(counts[name]??0)+1;
  statements.push(ctx.db.prepare(`INSERT ${name==='content_published_revisions'?'OR IGNORE ':name==='import_native_epoch'?'OR REPLACE ':''}INTO "${name}" (${names.map(n=>`"${n}"`).join(',')}) VALUES (${names.map(()=>'?').join(',')})`).bind(...names.map(n=>row[n]??null)));
 }
 statements.push(...importTriggers.after,...checkpointWrites);
 const originals=new Map(manifest.blobs.map(blob=>[blob.key,entries[blob.entry]!]));
 statements.push(...await prepareSearchRestoreStatements(ctx.db,manifest.tables,({storageKey,contentType})=>{
  const original=originals.get(storageKey);
  if(!original)throw new Error('A validated restore is missing an attachment original.');
  return attachmentSearchTextFromBytes(original,contentType);
 }));
 // Journal the disposable input in the same commit as workspace replacement.
 // Recovery must not depend on a response, witness read, or terminal-receipt scan.
 statements.push(ctx.db.prepare('INSERT INTO content_media_cleanup(storage_key,created_at) VALUES (?,?) ON CONFLICT DO NOTHING').bind(job.source_archive_key,now));
 const messages=[];
 if(pausedSchedules)messages.push(`Paused recurring record schedules: ${pausedSchedules}. An authorized editor can review and save each schedule to resume it.`);
 if(Object.keys(droppedAccess).length)messages.push(`Omitted access for removed members (${Object.entries(droppedAccess).map(([name,count])=>`${name.replaceAll('_',' ')}: ${count}`).join(', ')}).`);
 const report=messages.length?{message:messages.join(' ')}:{};
 statements.push(ctx.db.prepare("UPDATE portability_jobs SET state='completed',status_workspace_id=?,status_actor_id=?,counts_json=?,report_json=?,completed_at=?,updated_at=?,cleanup_json='[]',lease_id=NULL,lease_until=NULL WHERE id=?").bind(restoredOwner.workspace_id,restoredOwner.id,JSON.stringify(counts),JSON.stringify(report),now,now,job.id));
 // Canonical rows, native session reset, search, receipt and status remapping share one commit.
 try{await ctx.db.batch(statements);}catch{throw new ApiProblem(503,'RESTORE_COMMIT_FAILED','The staged workspace records could not be published. The destination was left unchanged.');}
}
