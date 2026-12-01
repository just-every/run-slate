import {resetDeployment} from '../../e2e/setup/reset-deployment';
import {test,expect,afterEach,vi} from 'vitest';
import {env} from 'cloudflare:test';
import {trialFixture} from './trial-fixture';
import {observeTrial,concludeTrial,prepareTrial,approveTrial} from '../../../src/core/features/experiments/service';
import {trialView} from '../../../src/core/features/experiments/view';
import {inquiryView,createInquiry} from '../../../src/core/features/inquiries/service';
import {dispatchEffect} from '../../../src/core/features/effects/service';
import {seedPage,seedPageGrant,seedContainerGrant} from '../../e2e/setup/fixtures';
afterEach(()=>vi.unstubAllGlobals());
test.for([
{name:"Trial-only source revocation fences standalone and nested plan and outcome disclosure",run:async()=>{
try {
const f=await trialFixture();const container=await env.DB.prepare('SELECT container_id FROM pages WHERE id=?').bind(f.page.pageId).first<string>('container_id');const page=await seedPage(container!,{authorMemberId:f.owner,title:'Trial-only confidential source'});await env.DB.prepare("INSERT INTO page_revisions(id,page_id,author_member_id,origin,content_hash,body_json,properties_json,created_at) VALUES(?,?,?,'autosave','trial-only','[]','{}',?)").bind(page.workingRevisionId,page.pageId,f.owner,f.ctx().now).run();const ref={kind:'page',sourceId:page.pageId,revisionId:page.workingRevisionId};await seedPageGrant(page.pageId,{principalKind:'member',principalId:f.owner,level:'full'});await seedPageGrant(page.pageId,{principalKind:'member',principalId:f.reader,level:'view'});await env.DB.prepare('UPDATE pages SET published_revision_id=? WHERE id=?').bind(page.workingRevisionId,page.pageId).run();const inquiry=await createInquiry(f.ctx(),{operationKey:'disclosure-inquiry',pageId:f.page.pageId,question:'Trial disclosure',refs:f.refs,audience:[f.owner,f.reader],hypotheses:[{statement:'A',disconfirmation:'Not A'},{statement:'B',disconfirmation:'Not B'}]});const startsAt=new Date(Date.now()+1000).toISOString(),endsAt=new Date(Date.now()+60000).toISOString();const prepared=await prepareTrial(f.ctx(),{operationKey:'disclosure-trial',inquiryId:inquiry.value.id,plan:{...f.plan,startsAt,endsAt,refs:[...f.refs,ref as typeof f.refs[number]],forecast:'Private trial forecast'}});const active=await approveTrial(f.ctx(),{id:prepared.value.id,operationKey:'disclosure-approval',expectedRevisionId:prepared.value.revisionId});await concludeTrial({...f.ctx(),now:new Date(Date.parse(endsAt)+1).toISOString()},{id:prepared.value.id,operationKey:'disclosure-conclusion',expectedRevisionId:active.value.revisionId,instrumentationRevision:f.plan.instrumentationRevision});expect((await trialView(f.context(f.reader),prepared.value.id)).plan.forecast).toBe('Private trial forecast');expect((await inquiryView(f.context(f.reader),inquiry.value.id)).trials).toHaveLength(1);await env.DB.prepare("DELETE FROM page_grants WHERE page_id=? AND principal_id=?").bind(page.pageId,f.reader).run();await expect(trialView(f.context(f.reader),prepared.value.id)).rejects.toBeTruthy();await expect(inquiryView(f.context(f.reader),inquiry.value.id)).rejects.toBeTruthy();
} finally {{await (vi.unstubAllGlobals());}}
}},
{name:"Treatment observations reject unrelated and out-of-window receipts and count exact trial exposure once",run:async()=>{
try {
const f=await trialFixture(),effect=await f.effect(0,true),input={id:f.trialId,operationKey:'trial-observe',subjectId:f.plan.effects[0]!.target,value:1,supportWork:0,observedAt:f.at().now,refs:f.refs,effectId:effect.id};await env.DB.prepare('UPDATE intelligence_runs SET input_json=? WHERE id=?').bind('{}',effect.runId).run();await expect(observeTrial(f.at(),input)).rejects.toMatchObject({code:'TRIAL_EXPOSURE_MISMATCH'});await env.DB.prepare('UPDATE intelligence_runs SET input_json=? WHERE id=?').bind(JSON.stringify({trialId:f.trialId}),effect.runId).run();await env.DB.prepare('UPDATE intelligence_effects SET receipt_json=? WHERE id=?').bind(JSON.stringify({...effect.receipt,committedAt:new Date(Date.parse(f.plan.startsAt)-1000).toISOString()}),effect.id).run();await expect(observeTrial(f.at(),input)).rejects.toMatchObject({code:'TRIAL_EXPOSURE_MISMATCH'});await env.DB.prepare('UPDATE intelligence_effects SET receipt_json=? WHERE id=?').bind(JSON.stringify(effect.receipt),effect.id).run();await observeTrial(f.at(),input);await observeTrial(f.at(),input);expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM intelligence_observations WHERE experiment_id=?').bind(f.trialId).first<number>('n')).toBe(1);
} finally {{await (vi.unstubAllGlobals());}}
}},
{name:"guardrail stops and conclusions cancel prepared trial work while preserving confirmed exposure",run:async()=>{
try {

 // Both terminal transitions cancel unsent work without erasing confirmed exposure.
 for(const run of [
  // Original case: A support guardrail atomically stops prepared work while retaining confirmed receipts
  async()=>{const f=await trialFixture(),confirmed=await f.effect(0,true),prepared=await f.effect(1);await observeTrial(f.at(),{id:f.trialId,operationKey:'trial-guardrail',subjectId:'c',value:3,supportWork:11,observedAt:f.at().now,refs:f.refs});expect(await env.DB.prepare('SELECT state FROM intelligence_experiments WHERE id=?').bind(f.trialId).first<string>('state')).toBe('stopped');expect(await env.DB.prepare('SELECT state FROM intelligence_effects WHERE id=?').bind(prepared.id).first<string>('state')).toBe('cancelled');await expect(dispatchEffect(f.at(),prepared.id)).rejects.toMatchObject({code:'RUN_STOPPED'});const retained=await env.DB.prepare('SELECT state,receipt_json FROM intelligence_effects WHERE id=?').bind(confirmed.id).first<{state:string;receipt_json:string}>();expect(retained!.state).toBe('confirmed');expect(JSON.parse(retained!.receipt_json)).toEqual(confirmed.receipt);
  },
  // Original case: Conclusion closes remaining prepared trial work without erasing prior confirmed exposure
  async()=>{const f=await trialFixture(),confirmed=await f.effect(0,true),prepared=await f.effect(1);await concludeTrial(f.at(61000),{id:f.trialId,operationKey:'trial-finish-work',expectedRevisionId:f.active.value.revisionId,instrumentationRevision:f.plan.instrumentationRevision});expect(await env.DB.prepare('SELECT state FROM intelligence_effects WHERE id=?').bind(prepared.id).first<string>('state')).toBe('cancelled');expect(await env.DB.prepare('SELECT state FROM intelligence_effects WHERE id=?').bind(confirmed.id).first<string>('state')).toBe('confirmed');expect(await env.DB.prepare('SELECT state FROM intelligence_experiments WHERE id=?').bind(f.trialId).first<string>('state')).toBe('completed');await expect(dispatchEffect(f.at(61000),prepared.id)).rejects.toMatchObject({code:'RUN_STOPPED'});
  }
 ]){
  await resetDeployment();
  try{await run();}finally{vi.unstubAllGlobals();}
  }

} finally {{await (vi.unstubAllGlobals());}}
}},
{name:"Unverifiable or changed measurements stay inconclusive despite the caller repeating the declared instrumentation hash",run:async()=>{
try {

 // Independent fixtures exercise the same behaviour through both paths.
 for(const scenario of [async()=>{const f=await trialFixture();for(const [index,assignment] of f.plan.assignment.entries())await env.DB.prepare('INSERT INTO intelligence_observations(id,experiment_id,subject_id,arm,value,support_work,observed_at,refs_json) VALUES(?,?,?,?,?,0,?,?)').bind('instrument-observation-'+index,f.trialId,assignment.subjectId,assignment.arm,assignment.arm==='treatment'?1:10,f.at().now,JSON.stringify(f.refs)).run();const result=await concludeTrial(f.at(61000),{id:f.trialId,operationKey:'trial-unverified-conclusion',expectedRevisionId:f.active.value.revisionId,instrumentationRevision:f.plan.instrumentationRevision});expect(result.value.outcome.classification).toBe('inconclusive');},
async()=>{
 const f=await trialFixture(),{createDatabase,saveField,createRecord}=await import('../../../src/core/features/databases/service'),{prepareTrial,approveTrial,requireTrial}=await import('../../../src/core/features/experiments/service'),{measurementRevision}=await import('../../../src/core/features/experiments/measurement');const containerId=await env.DB.prepare('SELECT container_id FROM pages WHERE id=?').bind(f.page.pageId).first<string>('container_id');await seedContainerGrant(containerId!,{principalKind:'member',principalId:f.owner,level:'full'});const db=await createDatabase(f.ctx(),{operationKey:'measurement-db',containerId:containerId!,title:'Actual measurement records'});const value=await saveField(f.ctx(),db.value.id,{operationKey:'measurement-value',expectedRevisionId:db.receipt.revisionId,field:{id:'value',name:'Minutes',type:'number',config:{},position:0}});const support=await saveField(f.ctx(),db.value.id,{operationKey:'measurement-support',expectedRevisionId:value.receipt.revisionId,field:{id:'support',name:'Support effort',type:'number',config:{},position:1}});const subjects=[];for(const [i,assignment] of f.plan.assignment.entries()){const record=await createRecord(f.ctx(),db.value.id,{operationKey:'measurement-record-'+i,title:assignment.subjectId,values:{value:assignment.arm==='treatment'?1:10,support:0}});subjects.push({subjectId:assignment.subjectId,pageId:record.value.pageId,valueFieldId:'value',supportFieldId:'support'});}
 const measurement={observeAfter:new Date(Date.now()+3000).toISOString(),subjects},prepared=await prepareTrial(f.ctx(),{operationKey:'measured-trial',inquiryId:f.inquiryId,plan:{...f.plan,startsAt:new Date(Date.now()+1000).toISOString(),measurement}}),active=await approveTrial(f.ctx(),{id:prepared.value.id,operationKey:'measured-approval',expectedRevisionId:prepared.value.revisionId}),plan=JSON.parse((await requireTrial(f.ctx(),prepared.value.id)).plan_json);expect(await measurementRevision(f.ctx(),measurement)).toBe(plan.instrumentationRevision);
 for(const [i,assignment] of f.plan.assignment.entries())await env.DB.prepare('INSERT INTO intelligence_observations(id,experiment_id,subject_id,arm,value,support_work,observed_at,refs_json) VALUES(?,?,?,?,?,0,?,?)').bind('measured-outcome-'+i,prepared.value.id,assignment.subjectId,assignment.arm,assignment.arm==='treatment'?1:10,f.at().now,JSON.stringify(f.refs)).run();
 await saveField(f.ctx(),db.value.id,{operationKey:'changed-measurement-definition',expectedRevisionId:support.receipt.revisionId,field:{id:'value',name:'A different event duration',type:'number',config:{},position:0}});expect(await measurementRevision(f.ctx(),measurement)).not.toBe(plan.instrumentationRevision);const result=await concludeTrial(f.at(61000),{id:prepared.value.id,operationKey:'changed-instrument-conclusion',expectedRevisionId:active.value.revisionId,instrumentationRevision:plan.instrumentationRevision});expect(result.value.outcome.classification).toBe('inconclusive');const retained=await env.DB.prepare('SELECT content_json FROM intelligence_revisions WHERE id=?').bind(result.value.methodRevision).first<string>('content_json');expect(JSON.parse(retained!).instrumentation.state).toBe('changed');expect(JSON.parse(retained!).plan.forecast).toBe(f.plan.forecast);
}])await scenario();

} finally {{await (vi.unstubAllGlobals());}}
}},
{name:"Direct dispatch rejects stopped and expired trial boundaries even if its procedure still runs",run:async()=>{
try {
const f=await trialFixture(),prepared=await f.effect(0);await env.DB.prepare("UPDATE intelligence_experiments SET state='stopped' WHERE id=?").bind(f.trialId).run();await expect(dispatchEffect(f.at(),prepared.id)).rejects.toMatchObject({code:'TRIAL_NOT_EXECUTABLE'});await env.DB.prepare("UPDATE intelligence_experiments SET state='active' WHERE id=?").bind(f.trialId).run();await expect(dispatchEffect(f.at(61000),prepared.id)).rejects.toMatchObject({code:'TRIAL_NOT_EXECUTABLE'});expect(await env.DB.prepare('SELECT state FROM intelligence_effects WHERE id=?').bind(prepared.id).first<string>('state')).toBe('prepared');
} finally {{await (vi.unstubAllGlobals());}}
}},
{name:"A stop after trial admission invalidates the atomic dispatch guard and preserves uncertain history",run:async()=>{
try {
const f=await trialFixture(),effect=await f.effect(0),{trialEffectAdmission}=await import('../../../src/core/features/experiments/effect-admission'),{requireRun}=await import('../../../src/core/features/runs/repository'),{stopTrial}=await import('../../../src/core/features/experiments/control');const guard=await trialEffectAdmission(f.at(),await requireRun(f.at(),effect.runId),effect.intent);await env.DB.prepare("UPDATE intelligence_effects SET state='uncertain',failure_reason='Lost response' WHERE id=?").bind(effect.id).run();await stopTrial(f.at(),{id:f.trialId,operationKey:'held-admission-stop',expectedRevisionId:f.active.value.revisionId,reason:'Owner stop'});await expect(env.DB.batch([guard!,env.DB.prepare("UPDATE intelligence_effects SET state='dispatched' WHERE id=?").bind(effect.id)])).rejects.toBeTruthy();expect(await env.DB.prepare('SELECT state FROM intelligence_effects WHERE id=?').bind(effect.id).first<string>('state')).toBe('uncertain');
} finally {{await (vi.unstubAllGlobals());}}
}}
])('$name', async ({ run }) => {
  await resetDeployment();
  await run();
});
