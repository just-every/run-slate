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
    if (req.url==='/api/imports/notion-members/preview') {
      res.writeHead(413,{'Content-Type':'application/json'});
      res.end(JSON.stringify({code:'ROSTER_TRANSACTION_LIMIT',details:{people:5000,groupMemberships:9500}}));
      return;
    }
    res.writeHead(Object.hasOwn(replies,req.url)?200:404,{'Content-Type':'application/json'});
    res.end(JSON.stringify(replies[req.url] ?? {}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve=>server.close(resolve)));
  const preview = (...files) => promisify(execFile)(process.execPath,[
    'scripts/move-from-notion.mjs','preview','tests/e2e/imports/fixtures/northline/Northline.zip',...files,
  ],{env:{...process.env,SLATE_APP_URL:'http://127.0.0.1:'+server.address().port,SLATE_SESSION_COOKIE:'local-test-fixture'}});
  const {stdout} = await preview();
  const report=JSON.parse(stdout);
  assert.deepEqual(report.unmapped.map(item=>item.archivePath),items.map(item=>item.detail));
  await assert.rejects(preview('tests/e2e/imports/fixtures/northline/members.csv'),error => {
    assert.match(error.stderr,/ROSTER_TRANSACTION_LIMIT.*5000.*9500/);
    return true;
  });
});
