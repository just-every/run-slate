import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { unzipSync, strFromU8, strToU8, zipSync } from 'fflate';
import { createApi } from '../../../src/core/app/hono';
import { parseNotionWorkspace } from '../../../src/core/features/imports/notion/workspace';
import { importBlocks } from '../../../src/core/features/imports/blocks';
import { parseCsv } from '../../../src/core/features/imports/csv';
import { resetDatabase } from '../setup/reset-database';
import { seedMember, seedWorkspace, sessionFor } from '../setup/fixtures';

async function fixture(name: string) {
  const result = await (env as typeof env & {TEST_IMPORT_FIXTURES:Fetcher}).TEST_IMPORT_FIXTURES.fetch('https://fixtures/'+name);
  expect(result.status).toBe(200);
  return new File([await result.arrayBuffer()],name);
}

it('moves a Notion workspace and its separate member roster with accounted losses, private readback and safe replay', async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'lina@example.com',displayName:'Lina Nyström',role:'owner',isSetupOwner:true});
  const cookie = await sessionFor(owner.memberId,{freshProof:true}), app = createApi();
  const request = (path:string, body?:FormData|Record<string,unknown>, as=cookie) =>
    app.request('https://slate.test/api'+path,{method:body?'POST':'GET',
      headers:{Cookie:as,Origin:"https://slate.test",...(body && !(body instanceof FormData)?{'Content-Type':'application/json'}:{})},
      ...(body?{body:body instanceof FormData?body:JSON.stringify(body)}:{})},env);
  const ok = async (path:string, body?:FormData|Record<string,unknown>) => {
    const res = await request(path,body), json = await res.json() as any;
    expect(res.status,JSON.stringify(json)).toBe(200);
    return json;
  };
  const count = (table:string) => env.DB.prepare('SELECT count(*) AS n FROM '+table).first<number>('n');
  const zip = await fixture('Northline.zip'), roster = await fixture('members.csv');
  const rosterForm = new FormData(); rosterForm.set('file',roster);
  const path = '/imports/notion-members/';
  expect((await request(path+'preview',rosterForm,'')).status).toBe(401);
  const preview = await ok(path+'preview',rosterForm);
  expect(preview.people).toEqual({input:25,carried:22,reported:3});
  expect(preview.groupMemberships).toEqual({input:23,carried:22,reported:1});
  expect(preview.entries.filter((p:{reason?:string})=>p.reason).map((p:{reason:string})=>p.reason)).toEqual([
    'Guest page grants are absent from the member CSV','Source role has no equivalent Slate role','Duplicate roster row',
  ]);
  expect(await count('members')).toBe(1);
  rosterForm.set('fingerprint','stale');
  expect((await request(path+'apply',rosterForm)).status).toBe(409);
  rosterForm.set('fingerprint',preview.fingerprint);
  expect((await request(path+'apply',rosterForm,await sessionFor(owner.memberId))).status).toBe(403);
  const complete = await ok(path+'apply',rosterForm);
  expect(await ok(path+'apply',rosterForm)).toEqual(complete);
  rosterForm.set('fingerprint','different-review');
  expect.soft((await request(path+'apply',rosterForm)).status).toBe(409);
  rosterForm.delete('fingerprint');
  expect.soft((await request(path+'apply',rosterForm)).status).toBe(400);
  rosterForm.set('fingerprint',preview.fingerprint);
  const personalOwners = await env.DB.prepare(`SELECT o.member_id FROM containers c JOIN container_owners o ON c.id=o.container_id
    WHERE c.workspace_id=? AND c.visibility='personal' AND c.key='personal:'||o.member_id`).bind(workspaceId).all();
  const newMembers = complete.entries.filter((p:{targetId?:string})=>p.targetId && p.targetId!==owner.memberId);
  expect.soft(personalOwners.results.map(r=>r.member_id)).toEqual(expect.arrayContaining(newMembers.map((p:{targetId:string})=>p.targetId)));
  const rosterRows = parseCsv(await roster.text()).slice(1,23);
  const directory = await ok('/members'), groups = await ok('/groups');
  expect(directory.items).toHaveLength(22);
  for (const [email,first,last,role,group] of rosterRows) {
    const member = directory.items.find((m:{email:string})=>m.email===email);
    expect(member).toMatchObject({displayName:first+' '+last,role:role==='Workspace owner'?'owner':'member',memberKind:'member'});
    expect(groups.items.find((g:{name:string})=>g.name===group).memberIds).toContain(member.id);
  }
  const memberCookie = await sessionFor(complete.entries[1].targetId,{freshProof:true});
  expect((await request(path+'apply',rosterForm,memberCookie)).status).toBe(403);
  expect(await count('mail_deliveries')).toBe(0);
  expect(await count('invitations')).toBe(0);

  const content = new FormData(); content.set('file',zip); content.set('format','notion-workspace'); content.set('operationKey','northline-content');
  const {id} = await ok('/imports',content), jobPath = '/imports/'+id;
  let job = await ok(jobPath+'/preview',{});
  expect.soft(job.report.sourceCounts.fields).toBe(6);
  expect.soft(job.report.counts.fields).toBe(6);
  expect(job.report.sourceCounts).toMatchObject({pages:81,records:72,databases:1,files:1});
  expect(job.report.unmapped).toContainEqual(expect.objectContaining({label:'Archive file was not present',detail:expect.stringMatching(/retired-map\.pdf$/)}));
  expect(await count('pages')).toBe(0);
  job = await ok(jobPath+'/apply',{fingerprint:job.report.fingerprint});
  for (let n=0; job.state!=='completed' && n<100; n++) job = await ok(jobPath+'/resume',{});
  expect(job.state).toBe('completed');
  expect(job.counts).toMatchObject({pages:82,versions:82,records:72,databases:1,files:1,containers:1});
  expect((await ok('/imports',content)).id).toBe(id);
  expect(await count('federation_imports')).toBe(1);
  expect(await count('database_records')).toBe(72);
  expect(await count('pages')).toBe(82);
  const db = await env.DB.prepare('SELECT id,page_id FROM databases').first<{id:string;page_id:string}>();
  const records = (await env.DB.prepare('SELECT p.id,p.title,p.parent_page_id FROM database_records r JOIN pages p ON p.id=r.page_id').all<{id:string;title:string;parent_page_id:string}>()).results;
  expect(records.every(r=>r.parent_page_id===db!.page_id)).toBe(true);
  const archive = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  const table = Object.keys(archive).find(name=>name.endsWith('_all.csv'))!;
  const [header,...rows] = parseCsv(strFromU8(archive[table]!).replace(/^\uFEFF/,''));
  for (const row of rows) {
    const record = records.find(r=>r.title===row[0])!;
    const recordPath = '/databases/'+db!.id+'/records/'+record.id;
    const view = await ok(recordPath);
    for (const [i,key] of header!.entries()) {
      const field = view.fields.find((f:{name:string})=>f.name===key);
      expect(view.values[field.id]).toEqual(key==='Complete'?row[i]==='Yes':row[i]);
    }
    if (row===rows[0] || row===rows[1] || row===rows[2] || row===rows[3] || row===rows.at(-1)) {
      expect((await request(recordPath,undefined,memberCookie)).status).toBe(404);
      expect((await request(recordPath,undefined,'')).status).toBe(401);
    }
  }
  const file = await env.DB.prepare('SELECT id,page_id FROM files').first<{id:string;page_id:string}>();
  const media = await request('/media/'+file!.id);
  expect(await media.text()).toBe('Calibration interval 90 days. ±0.3 mm.\n');
  const page = await ok('/pages/'+file!.page_id);
  expect(JSON.stringify(page.blocks)).toContain('Calibration notes');
  expect(await count('mail_deliveries')).toBe(0);
  expect(await count('invitations')).toBe(0);
},120_000);

it('refuses ambiguous or stale member mappings and never restores access from an old roster receipt',async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'operator@example.com',displayName:'Company operator',role:'owner',isSetupOwner:true});
  const cookie = await sessionFor(owner.memberId,{freshProof:true});
  const app = createApi(), prefix='Email,First Name,Last Name,Role,Groups,User ID\r\n';
  const rows = [
    'aria@example.com,Aria,Ng,Member,Accounts,3e08761a-c998-4c26-9dbb-108e18919f10',
    'collision@example.com,Pat,Li,Member,,5afbcd00-b01c-41d9-85b4-6d51fd497407',
    'collision@example.com,Bo,Li,Workspace owner,,633a2ee9-e854-44fa-bde3-0000ed13297e',
  ];
  const invoke = async (mode:string,csv:string,fingerprint?:string) => {
    const form=new FormData();form.set('file',new File([csv],'directory.csv'));
    if(fingerprint)form.set('fingerprint',fingerprint);
    return app.request('https://slate.test/api/imports/notion-members/'+mode,{method:'POST',headers:{cookie,origin:'https://slate.test'},body:form},env);
  };
  expect((await invoke('preview','Name,Email\nFirst,person@example.com')).status).toBe(400);
  const csv=prefix+rows.join('\r\n');
  const initial=await (await invoke('preview',csv)).json<any>();
  expect(initial.people).toEqual({input:3,carried:1,reported:2});
  expect(initial.entries.slice(1).every((r:{reason:string})=>r.reason==='Conflicting identity rows in roster')).toBe(true);
  const group=await app.request('https://slate.test/api/groups',{method:'POST',headers:{cookie,origin:'https://slate.test','content-type':'application/json'},
    body:JSON.stringify({operationKey:'existing-accounts-group',name:'Accounts',memberIds:[owner.memberId]})},env);
  expect(group.status).toBe(200);
  expect((await invoke('apply',csv,initial.fingerprint)).status).toBe(409);
  const reviewed=await (await invoke('preview',csv)).json<any>();
  expect(reviewed.memberships[0].reason).toBe('Existing Slate group may grant additional access');
  const applied=await invoke('apply',csv,reviewed.fingerprint);
  expect(applied.status).toBe(200);
  const member=reviewed.entries[0].targetId;
  expect(await env.DB.prepare('SELECT count(*) AS n FROM group_members').first('n')).toBe(1);
  await env.DB.prepare("UPDATE members SET status='removed' WHERE id=?").bind(member).run();
  expect((await invoke('apply',csv,reviewed.fingerprint)).status).toBe(200);
  expect(await env.DB.prepare('SELECT status FROM members WHERE id=?').bind(member).first('status')).toBe('removed');
  const updated=await (await invoke('preview',csv+'\r\n')).json<any>();
  expect(updated.people.carried).toBe(0);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM mail_deliveries').first('n')).toBe(0);
});

it('preserves punctuation in the exported title and accepts a full database without any Markdown children', () => {
  const id = 'e122d5050c9f4a60ab17b94a667e1a30';
  const parse = (name:string,body:string) => parseNotionWorkspace({name:'Workspace.zip',bytes:zipSync({[name]:strToU8(body)})});
  expect(parse('Field notes '+id+'.md','# Ops / field_notes\n\nReady.').pages[0]?.title).toBe('Ops / field_notes');
  const csv = parse('Survey '+id+'_all.csv','Name,Status\r\nBrief,Archived\r\n,\r\n');
  expect(csv.databases).toHaveLength(1);
  expect(csv.records[0]?.fields).toEqual({Name:'Brief',Status:'Archived'});
  expect(csv.records).toHaveLength(2);
  expect(csv.records[1]?.fields).toEqual({Name:null,Status:null});
  expect(csv.report.warnings).toContainEqual(expect.objectContaining({sourceId:csv.records[1]?.sourceId,label:expect.stringContaining("no title")}));
  expect(csv.report.unmapped).toEqual([]);
});

it('retains invoice precision, formatted currency and significant whitespace when CSV supplies no type', () => {
  const csv = 'Name,Total,Billed,Notes,Quantity\r\nOrder 1,90071992547409.91,"$1,234.50",paid ,2\r\nOrder 2,0.123456789012345678,"1.234,50 EUR",paid,3';
  const parsed = parseNotionWorkspace({name:'Ledger.zip',bytes:zipSync({'Invoices_all.csv':strToU8(csv)})});
  expect(parsed.records.map(row => row.fields)).toEqual([
    {Name:'Order 1',Total:'90071992547409.91',Billed:'$1,234.50',Notes:'paid ',Quantity:2},
    {Name:'Order 2',Total:'0.123456789012345678',Billed:'1.234,50 EUR',Notes:'paid',Quantity:3},
  ]);
});

it('keeps the alternative text on each use of an exported image', () => {
  const parsed = parseNotionWorkspace({name:'Boards.zip',bytes:zipSync({
    'Board.md':strToU8('# Board\n\n![Day_shift](photo.png)\n\n![Night shift](photo.png)'),
    'photo.png':new Uint8Array([1]),
  })});
  const blocks = importBlocks(parsed.pages[0]!.blocks,(_kind,id)=>id,parsed.media);
  expect(blocks.map(block=>block.content)).toMatchObject([{alt:'Day_shift'},{alt:'Night shift'}]);
});

it('refuses to collapse two exported page bodies under one source ID', () => {
  const bytes = zipSync({
    'A/Old title aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md':strToU8('# Old title\n\nFirst body'),
    'B/New title aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.md':strToU8('# New title\n\nSecond body'),
  });
  expect(() => parseNotionWorkspace({name:'Duplicate.zip',bytes})).toThrow(/duplicate.*page/i);
});

it('accounts for every group entry, sign-in address and prior source identity during roster changes',async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'owner@example.test',displayName:'Owner',role:'owner',isSetupOwner:true});
  const cookie = await sessionFor(owner.memberId,{freshProof:true});
  const request = async (rows:string[],apply?:string) => {
    const form = new FormData();
    form.set('file',new File([['User ID,Email,First Name,Last Name,Role,Groups',...rows].join('\n')],'members.csv'));
    if (apply) form.set('fingerprint',apply);
    const response = await createApi().request('https://slate.test/api/imports/notion-members/'+(apply?'apply':'preview'),{
      method:'POST',headers:{cookie,origin:'https://slate.test'},body:form,
    },env);
    expect(response.status).toBe(200);
    return response.json<any>();
  };
  const source = '01890c6c-5d93-44c8-8804-8ab35a1f5f12';
  const other = '7c265d63-d810-4c95-a04d-a7791ac86cde';
  const existingId = '037ae031-c33e-403c-868a-e44d790ba35e';
  const existingRow = existingId+',owner@example.test,Owner,,Workspace owner,';
  const first = await request([existingRow]);
  expect(first.entries[0].targetId).toBe(owner.memberId);
  await request([existingRow],first.fingerprint);
  const moved = await request([existingRow.replace('owner@example','replacement@example')]);
  expect.soft(moved.people.reported).toBe(1);
  const relabeled = await request([existingRow.replace(existingId,other)]);
  expect.soft(relabeled.people.reported).toBe(1);

  await seedMember(workspaceId,{email:'Case@example.test',displayName:'Case Person',role:'member'});
  await seedMember(workspaceId,{email:'case@example.test',displayName:'Case Person',role:'member'});
  const ambiguous = await request([other+',case@example.test,Case,Person,Member,']);
  expect.soft(ambiguous.people.reported).toBe(1);
  const foreign = await seedWorkspace();
  const outside = await seedMember(foreign.workspaceId,{email:'lee@example.test',displayName:'Lee Stone',role:'member'});
  const rows = [source+',lee@example.test,Lee,Stone,Member,"Ops, Ops"','085e547c-22ec-4931-ba01-6aeadec830ab,<untidy>@example.test,Mail,User,Member,'];
  const preview = await request(rows);
  expect(preview.entries[0].targetId).not.toBe(outside.memberId);
  expect.soft(preview.people).toEqual({input:2,carried:1,reported:1});
  expect.soft(preview.groupMemberships).toEqual({input:2,carried:1,reported:1});
  await request(rows,preview.fingerprint);
  const changed = await request([other+',lee@example.test,Lee,Stone,Member,']);
  expect.soft(changed.people.carried).toBe(0);
  expect.soft(changed.entries[0].reason).toBeTruthy();
  // A native rename must keep the group's identity and members. The old name
  // in a subsequent roster cannot claim the renamed group or abort admission.
  const groupId = preview.groupEntries[0].targetId;
  await env.DB.prepare("UPDATE groups SET name='Field ops' WHERE id=?").bind(groupId).run();
  const nextRows = [other+',new@example.test,New,Person,Member,Ops'];
  const next = await request(nextRows);
  expect(next.groupMemberships).toEqual({input:1,carried:1,reported:0});
  expect.soft(next.groupEntries[0].targetId).not.toBe(groupId);
  await request(nextRows,next.fingerprint);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM group_members WHERE group_id=?').bind(groupId).first('n')).toBe(1);
  expect(await env.DB.prepare("SELECT gm.member_id FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE g.name='Ops'").first('member_id')).toBe(next.entries[0].targetId);

  // Native author erasure redacts historical receipts. A provisioned account
  // still has its original Notion user ID and cannot be claimed by a new ID.
  await env.DB.prepare("UPDATE core_entity_revisions SET content_json='{}' WHERE author_member_id=? AND entity_kind='notion-roster'").bind(owner.memberId).run();
  const afterErasure = await request(['77d43e39-ed19-4eb9-bbee-ee6785bc724b,lee@example.test,Lee,Stone,Member,']);
  expect(afterErasure.people.reported).toBe(1);
});

it('names CSV-only record pages from the title column even when another header is a year',async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'owner@example.test',displayName:'Owner',role:'owner',isSetupOwner:true});
  const cookie = await sessionFor(owner.memberId);
  const app = createApi();
  const post = async (path:string,body:FormData|Record<string,unknown>) => {
    const response = await app.request('https://slate.test/api/imports'+path,{method:'POST',
      headers:{cookie,origin:'https://slate.test',...(body instanceof FormData?{}:{'content-type':'application/json'})},
      body:body instanceof FormData?body:JSON.stringify(body)},env);
    expect(response.status).toBe(200);
    return response.json<any>();
  };
  const form = new FormData();
  form.set('file',new File([zipSync({'Invoices_all.csv':strToU8('Client,2026\r\nNorthline,360')}) as Uint8Array<ArrayBuffer>],'Invoices.zip'));
  form.set('operationKey','invoice-title-field');
  form.set('format','notion-workspace');
  const {id} = await post('',form);
  const review = await post('/'+id+'/preview',{});
  let job = await post('/'+id+'/apply',{fingerprint:review.report.fingerprint});
  for (let i=0;i<50 && job.state!=='completed';i++) job=await post('/'+id+'/resume',{});
  expect(job.state).toBe('completed');
  expect(await env.DB.prepare('SELECT p.title FROM database_records r JOIN pages p ON p.id=r.page_id').first('title')).toBe('Northline');
});

it('commits an ordinary 250-person roster within the native import SQL request budget', async () => {
  await resetDatabase(env.DB);
  const {workspaceId} = await seedWorkspace();
  const owner = await seedMember(workspaceId,{email:'owner@example.test',displayName:'Owner',role:'owner',isSetupOwner:true});
  const cookie=await sessionFor(owner.memberId,{freshProof:true});
  const sizes:number[]=[];
  const database=new Proxy(env.DB,{get(db,key){
    if(key==='batch')return (statements:D1PreparedStatement[])=>{sizes.push(statements.length);return db.batch(statements);};
    const value=Reflect.get(db,key,db);
    return typeof value==='function'?value.bind(db):value;
  }});
  const rows=Array.from({length:250},(_,i)=>[crypto.randomUUID(),`person${i}@example.test`,'Team',String(i),'Member','Office'].join(','));
  const file=new File([['User ID,Email,First Name,Last Name,Role,Groups',...rows].join('\n')],'directory.csv');
  const app=createApi(), form=new FormData();
  form.set('file',file);
  for(const mode of ['preview','apply']){
    const result=await app.request('https://slate.test/api/imports/notion-members/'+mode,{method:'POST',headers:{cookie,origin:'https://slate.test'},body:form},{...env,DB:database});
    expect(result.status).toBe(200);
    const receipt=await result.json<any>();
    expect(receipt.people).toEqual({input:250,carried:250,reported:0});
    form.set('fingerprint',receipt.fingerprint);
  }
  expect(await env.DB.prepare("SELECT count(*) AS n FROM containers WHERE visibility='personal'").first('n')).toBe(250);
  expect(await env.DB.prepare('SELECT count(*) AS n FROM group_members').first('n')).toBe(250);
  expect.soft(Math.max(...sizes)).toBeLessThanOrEqual(980);
  // A valid file can fit the upload limit while its reviewed changes and
  // complete receipt exceed the native transaction's byte budget.
  const largeRows=Array.from({length:5000},(_,i)=>[crypto.randomUUID(),`large${i}@example.test`,'Roster',String(i),'Member','Staff'].join(','));
  const large=new File([['User ID,Email,First Name,Last Name,Role,Groups',...largeRows].join('\n')],'large.csv');
  expect(large.size).toBeLessThan(1024*1024);
  form.set('file',large);
  const refused=await app.request('https://slate.test/api/imports/notion-members/preview',{method:'POST',headers:{cookie,origin:'https://slate.test'},body:form},env);
  expect(refused.status).toBe(413);
  expect(await refused.json()).toMatchObject({code:'ROSTER_TRANSACTION_LIMIT',details:{people:5000}});
  expect(await env.DB.prepare('SELECT count(*) AS n FROM members').first('n')).toBe(251);
});
