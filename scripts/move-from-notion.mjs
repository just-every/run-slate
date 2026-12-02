#!/usr/bin/env node
import { openAsBlob, createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';

const {positionals,values} = parseArgs({allowPositionals:true,options:{review:{type:'string'}}});
const [mode, archive, roster, ...rest] = positionals;
if (!['preview','apply'].includes(mode) || !archive || rest.length || (mode === 'apply' && !values.review))
  throw Error('Usage: node scripts/move-from-notion.mjs preview|apply WORKSPACE.zip [MEMBERS.csv] [--review FINGERPRINT]');
const base = new URL(process.env.SLATE_APP_URL);
if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname)))
  throw Error('Slate needs HTTPS or a local loopback address.');
const deadline = AbortSignal.timeout(30*60_000);
const cookie = process.env.SLATE_SESSION_COOKIE;
if (!cookie) throw Error('Provide the signed-in owner session in SLATE_SESSION_COOKIE.');

async function call(path, options = {}) {
  const response = await fetch(new URL('/api/imports' + path,base), {
    ...options, headers:{Cookie:cookie,Origin:base.origin,...options.headers}, redirect:'error',
    signal:AbortSignal.any([deadline,AbortSignal.timeout(120_000)]),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    const code = problem.code ?? problem.error?.code ?? response.statusText;
    const counts = problem.details;
    const size = code === 'ROSTER_TRANSACTION_LIMIT' && Number.isSafeInteger(counts?.people) && Number.isSafeInteger(counts?.groupMemberships)
      ? ` (${counts.people} roster rows, ${counts.groupMemberships} group membership entries; preview smaller rosters)` : '';
    throw Error(`Slate HTTP ${response.status} at ${path}: ${code}${size}`);
  }
  return response.json();
}
function post(path, body) {
  return call(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}

const zip = await openAsBlob(archive,{type:'application/zip'});
const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) hash.update(chunk);
const metadata = {operationKey:'notion:'+hash.digest('hex'),name:basename(archive),format:'notion-workspace',mediaType:zip.type,sizeBytes:zip.size};
const {id} = await call('/stream',{method:'POST',headers:{'X-Import-Metadata':encodeURIComponent(JSON.stringify(metadata))},body:zip});
const jobPath = '/'+encodeURIComponent(id);
let job = await call(jobPath);
if (job.state === 'queued') job = await post(jobPath+'/preview',{});
const resumable = ['preparing','running','indexing'];
if (!['preview','completed',...resumable].includes(job.state)) throw Error(`Import ${id} is ${job.state}; review its retained report in Settings.`);

async function people(action, fingerprint) {
  const form = new FormData();
  form.set('file',await openAsBlob(roster,{type:'text/csv'}),basename(roster));
  if (fingerprint) form.set('fingerprint',fingerprint);
  return call('/notion-members/'+action,{method:'POST',body:form});
}
let members = roster ? await people('preview') : undefined;
const review = createHash('sha256').update(JSON.stringify([id,job.report.fingerprint,members?.fingerprint ?? null])).digest('hex');
if (mode === 'apply') {
  if (review !== values.review) throw Error('The reviewed inputs changed. Run preview again.');
  // A restarted command uses the same native job and durable roster receipt.
  if (job.state === 'preview') job = await post(jobPath+'/apply',{fingerprint:job.report.fingerprint});
  while (resumable.includes(job.state)) job = await post(jobPath+'/resume',{});
  if (job.state !== 'completed') throw Error(`Import ${id} stopped in ${job.state}.`);
  if (members?.state === 'preview') members = await people('apply',members.fingerprint);
}
async function section(name) {
  const items = [];
  for (let page=0; page<(job.report.sections[name]?.pages ?? 0); page++) {
    const result = await call(`${jobPath}/report/${name}?page=${page}`);
    for (const {sourceId,targetId,kind,label,detail} of result.items) {
      // Some native reports include source property values. Keep record contents out of the agent receipt.
      const reason = kind === 'page' && detail?.startsWith('Source property ledger')
        ? 'Source page properties retained in the import report'
        : detail?.startsWith('Archive-relative target') ? detail : label;
      const archivePath = label === 'Archive file was not present' ? detail : undefined;
      items.push({sourceId,targetId,reason,archivePath});
    }
  }
  return items;
}
console.log(JSON.stringify({id,review,state:job.state,source:job.report.sourceCounts,native:job.report.counts,
  unmapped:await section('unmapped'),warnings:await section('warnings'),roster:members ?? {state:'not-supplied',reason:'The workspace ZIP omits membership. Supply Notion’s separate member CSV to import people.'}},null,2));
