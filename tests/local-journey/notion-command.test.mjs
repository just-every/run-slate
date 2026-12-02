import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';

test('command receipt identifies each missing file when a page refers to more than one', async t => {
  const items = ['old/one.pdf','old/two.pdf'].map(detail => ({
    kind:'construct',sourceId:'page1',label:'Archive file was not present',detail,
  }));
  const server = createServer(async (req,res) => {
    for await (const _ of req) { /* consume the streaming upload */ }
    const replies = {
      '/api/imports/stream':{id:'reviewed'},
      '/api/imports/reviewed':{state:'preview',report:{fingerprint:'test-review',sections:{unmapped:{pages:1}}}},
      '/api/imports/reviewed/report/unmapped?page=0':{items},
    };
    res.writeHead(Object.hasOwn(replies,req.url)?200:404,{'Content-Type':'application/json'});
    res.end(JSON.stringify(replies[req.url] ?? {}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve=>server.close(resolve)));
  const {stdout} = await promisify(execFile)(process.execPath,[
    'scripts/move-from-notion.mjs','preview','tests/e2e/imports/fixtures/northline/Northline.zip',
  ],{env:{...process.env,SLATE_APP_URL:'http://127.0.0.1:'+server.address().port,SLATE_SESSION_COOKIE:'local-test-fixture'}});
  const report=JSON.parse(stdout);
  assert.deepEqual(report.unmapped.map(item=>item.archivePath),items.map(item=>item.detail));
});
