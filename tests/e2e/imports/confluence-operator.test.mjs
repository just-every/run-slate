import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveFromConfluence } from '../../../scripts/move-from-confluence.mjs';

const fixtures = new URL('./fixtures/confluence-rehearsal/', import.meta.url);
const roster = { fingerprint:'reviewed', counts:{input:2,active:2,toCreate:0,notCarried:0}, entries:[
  {row:1,sourceId:'account-a',memberId:'member-a',outcome:'active'},
  {row:2,sourceId:'account-b',memberId:'member-b',outcome:'active'},
]};
const principals = [
  {kind:'member',sourceId:'confluence-member:legacy-key',accountId:'account-a',automaticAccess:true},
  {kind:'member',sourceId:'confluence-member:account-a',accountId:'account-b',automaticAccess:false},
];
async function run(state,apply,mappings=[]) {
  const stages=new Map(), writes=[];
  let job={id:'job-1', state, report:{principals,mappings,fingerprint:'space-review',access:{},sections:{}}};
  const call=async(path,options)=>{
    if(path.endsWith('/confluence-roster/preview')) return roster;
    if(path.endsWith('/confluence-roster/apply')) { writes.push('roster'); return roster; }
    if(path.endsWith('/stream')) return {id:job.id};
    if(path.endsWith('/preview')) job={...job, report:{...job.report,mappings:JSON.parse(options.body).mappings}};
    if(path.endsWith('/job-1/apply')) { writes.push('space'); job={...job,state:'completed'}; }
    return job;
  };
  const options={call,stage:(name,data)=>stages.set(name,data),
    spaceFile:new URL('northwind-ops.zip',fixtures).pathname,usersFile:new URL('users.csv',fixtures).pathname,
    site:'company.atlassian.net',roleColumn:'Role - Confluence - company'};
  let result=await moveFromConfluence({...options,apply:false});
  if(apply) result=await moveFromConfluence({...options,apply:true,review:stages.get('move review')?.fingerprint});
  return {...result,stages,writes};
}
test('operator joins on the Cloud account ID and withholds unproven source space access',async()=>{
  const {job}=await run('preview',true);
  assert.deepEqual(job.report.mappings,[{kind:'member',sourceId:'confluence-member:legacy-key',targetId:'member-a'}]);
});
test('operator refuses a replay whose completed space has a different principal mapping',async()=>{
  await assert.rejects(run('completed',true,[]),/mapping/i);
});
test('operator shows the extrapolated access mappings and roster decisions before Apply',async()=>{
  const preview=await run('preview',false);
  assert.deepEqual(preview.writes,[]);
  const review=JSON.stringify([...preview.stages]);
  for(const expected of ['legacy-key','member-a','account-b']) assert.ok(review.includes(expected));
});

test('the operator identifies a space upload by its site and bytes across local filenames',async()=>{
  const {mkdtemp,copyFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'slate-rename-'));
  const original=new URL('northwind-ops.zip',fixtures).pathname, renamed=join(dir,'download (2).zip');
  const key=async(spaceFile,site)=>{
    let metadata;
    const call=async(path,options)=>{
      if(path.endsWith('/preview')) return roster;
      if(path.endsWith('/stream')) {metadata=JSON.parse(decodeURIComponent(options.headers['X-Import-Metadata']));return {id:'retained'};}
      return {id:'retained',state:'preview',report:{principals:[],mappings:[]}};
    };
    await moveFromConfluence({call,site,spaceFile,usersFile:new URL('users.csv',fixtures).pathname,roleColumn:'Role - Confluence - company',apply:false,stage:()=>{}});
    return metadata;
  };
  try {
    await copyFile(original,renamed);
    const first=await key(original,'company.atlassian.net'), second=await key(renamed,'company.atlassian.net');
    assert.equal(first.operationKey,second.operationKey);
    assert.notEqual(first.operationKey,(await key(original,'another.atlassian.net')).operationKey);
  } finally {await rm(dir,{recursive:true});}
});

test('a changed roster after the operator preview cannot be applied with the earlier review digest',async()=>{
  const original=await run('preview',false);
  const reviewed=original.stages.get('move review')?.fingerprint;
  const writes=[];
  const call=async(path)=>{
    if (path.endsWith('/confluence-roster/preview')) return {...roster,fingerprint:'changed-roster'};
    if (path.endsWith('/confluence-roster/apply')) { writes.push(path); return roster; }
    if (path.endsWith('/stream')) return {id:'job-1'};
    return {id:'job-1',state:'preview',report:{principals,mappings:[],fingerprint:'space-review',access:{}}};
  };
  await assert.rejects(moveFromConfluence({call,apply:true,review:reviewed,stage:()=>{},
    spaceFile:new URL('northwind-ops.zip',fixtures).pathname,usersFile:new URL('users.csv',fixtures).pathname,
    site:'company.atlassian.net',roleColumn:'Role - Confluence - company'}),/review/i);
  assert.deepEqual(writes,[]);
  assert.match(reviewed,/^[a-f0-9]{64}$/);
});
