import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const running = new Set(['preparing', 'running', 'indexing']);
const terminal = new Set(['completed', 'preview']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function moveFromConfluence({ call, spaceFile, usersFile, site, roleColumn, apply, stage }) {
  const [archive, roster] = await Promise.all([readFile(spaceFile), readFile(usersFile)]);
  const name = basename(spaceFile);
  const rosterHeaders = { 'Content-Type': 'text/csv', 'X-Confluence-Site': site, 'X-Confluence-Role-Column': roleColumn };
  let rosterReceipt = await call('/api/imports/confluence-roster/preview', { method: 'POST', headers: rosterHeaders, body: roster });
  stage('roster preview', rosterReceipt.counts);

  const metadata = { operationKey: 'confluence:' + digest(JSON.stringify([name, digest(archive)])),
    format: 'confluence-space', name, mediaType: 'application/zip', sizeBytes: archive.length };
  const upload = await call('/api/imports/stream', {
    method: 'POST', headers: { 'Content-Type': 'application/zip', 'X-Import-Metadata': encodeURIComponent(JSON.stringify(metadata)) }, body: archive,
  });
  const route = '/api/imports/' + upload.id;
  const post = (action, body) => call(route + '/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let job = await call(route);
  if (['queued', 'failed'].includes(job.state)) job = await post('preview', {});

  const previewReport = { id: job.id, state: job.state, input: job.report.sourceRows, native: job.report.counts ?? job.counts, reportSections: sectionCounts(job) };
  stage('space review', previewReport);
  if (!apply) return { job, rosterReceipt };
  if (!terminal.has(job.state) && !running.has(job.state)) throw new Error('The retained job is ' + job.state + '.');
  if (job.report.capExceeded) throw new Error('The reviewed space plan exceeds the import limit.');

  rosterReceipt = await call('/api/imports/confluence-roster/apply', {
    method: 'POST', headers: { ...rosterHeaders, 'X-Import-Fingerprint': rosterReceipt.fingerprint }, body: roster,
  });
  stage('roster applied', { ...rosterReceipt.counts,
    notCarriedRows: rosterReceipt.entries.filter(entry => entry.outcome === 'not-carried') });

  if (job.state === 'preview') {
    // The operator selects the site roster. The same exact Atlassian ID has
    // to occur in both files before the agent proposes a named grant.
    const memberIds = new Map(rosterReceipt.entries.filter(entry => entry.memberId).map(entry => ['confluence-member:' + entry.sourceId, entry.memberId]));
    const mappings = job.report.principals
      .filter(principal => principal.kind === 'member' && memberIds.has(principal.sourceId))
      .map(principal => ({ sourceId: principal.sourceId, kind: principal.kind, targetId: memberIds.get(principal.sourceId) }));
    if (JSON.stringify(mappings) !== JSON.stringify(job.report.mappings)) job = await post('preview', { mappings });
    stage('access reviewed', job.report.access);
    job = await post('apply', { fingerprint: job.report.fingerprint });
  }

  let attempts = 0;
  while (running.has(job.state) && attempts++ < 300) {
    job = await post('resume', {});
    if (running.has(job.state)) await sleep(50);
  }
  if (job.state !== 'completed') throw new Error('Space import ended in ' + job.state + '.');
  stage('space complete', { id: job.id, native: job.counts, source: job.report.sourceCounts, reportSections: sectionCounts(job) });
  return { job, rosterReceipt };
}

function sectionCounts(job) {
  return Object.fromEntries(Object.entries(job.report.sections ?? {}).map(([section, value]) => [section, value.count]));
}

async function main() {
  const { values } = parseArgs({ options: {
    origin: { type: 'string' }, 'session-file': { type: 'string' }, space: { type: 'string' }, users: { type: 'string' },
    site: { type: 'string' }, 'role-column': { type: 'string' }, apply: { type: 'boolean' },
  } });
  if (['origin', 'session-file', 'space', 'users', 'site', 'role-column'].some(option => !values[option])) {
    throw new Error('Supply --origin, --session-file, --space, --users, --site and --role-column. Add --apply after reviewing the preview and taking a restore point.');
  }
  const destination = new URL(values.origin);
  const { origin } = destination;
  if (destination.protocol !== 'https:' &&
    (destination.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(destination.hostname))) {
    throw new Error('Use HTTPS or an HTTP loopback origin.');
  }
  const cookie = (await readFile(values['session-file'], 'utf8')).trim();
  const credentials = cookie.split(';').map(part => part.trim());
  if (credentials.filter(part => /^slate_session=[A-Za-z0-9_-]+$/.test(part)).length !== 1 ||
    credentials.some(part => !/^(?:slate_session|rer_dev_gate_\d+)=[A-Za-z0-9_-]+$/.test(part))) {
    throw new Error('The session file must contain the Slate session cookie and, for local dev, its gate cookie.');
  }
  const call = async (path, options) => {
    const response = await fetch(origin + path, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(120_000),
      headers: { ...options?.headers, Cookie: cookie, Origin: origin },
    });
    const body = await response.json();
    if (!response.ok) throw new Error(path + ' returned ' + response.status + ' (' + (body.code ?? 'unknown') + ')');
    return body;
  };
  const started = performance.now();
  await moveFromConfluence({
    call, spaceFile: values.space, usersFile: values.users, site: values.site, roleColumn: values['role-column'],
    apply: values.apply, stage: (stage, data) => console.log(JSON.stringify({ stage, elapsedMs: Math.round(performance.now() - started), ...data })),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
