import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workshop } from '../service.js';

async function server(t) {
  const root = await mkdtemp(join(tmpdir(), 'trace-web-'));
  const service = workshop({ root });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    service.closeAllConnections();
    await new Promise(resolve => service.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + service.address().port;
  return {
    origin, root,
    get: route => fetch(origin + route),
    submit: (action, input, token) => fetch(origin + '/v1/work/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Operation-Id': token },
      body: JSON.stringify(input),
    }),
  };
}

async function lots(http) {
  return (await (await http.get('/v1/inventory')).json()).lots;
}

async function review(http, id, time, degrees, note) {
  const prior = (await lots(http)).find(row => row.id === id);
  const res = await http.submit('review', {
    id, revision: prior.revision, at: time, measured: degrees, note, sealed: true,
  }, 'test-review-' + id + '-' + prior.revision);
  assert.equal(res.status, 201);
  return res.json();
}

async function weighing(http) {
  await review(http, 'L-101', 505, 62, '最初北坡到货检查');
  await review(http, 'L-102', 510, 63, '最初河岔到货检查');
  const rows = await lots(http);
  return {
    label: '周末装箱', product: 'pear', at: 610, units: 24, kept: 1500, loss: 500,
    inputs: [
      { id: 'L-101', grams: 5000, revision: rows.find(row => row.id === 'L-101').revision },
      { id: 'L-102', grams: 3000, revision: rows.find(row => row.id === 'L-102').revision },
    ],
  };
}

test('HTTP 平行提交同一版称重，只记一份投入与分装', async t => {
  const http = await server(t);
  const body = await weighing(http);
  const [a, b] = await Promise.all([
    http.submit('pack', body, 'pack-a'),
    http.submit('pack', { ...body, label: '周末另一笔' }, 'pack-b'),
  ]);
  const accepted = [a, b].find(response => response.status === 201);
  const conflict = [a, b].find(response => response.status === 409);
  assert.ok(accepted);
  assert.ok(conflict);
  const { entity } = await accepted.json();
  assert.equal((await conflict.json()).code, 'revision');
  const floor = await (await http.get('/v1/floor')).json();
  assert.equal(floor.runs.length, 1);
  assert.equal(floor.runs[0].id, entity);
  assert.equal(floor.runs[0].inputs, undefined);
  const raw = await lots(http);
  assert.equal(raw.find(x => x.id === 'L-101').remaining, 8200);
  assert.equal(raw.find(x => x.id === 'L-102').remaining, 6600);
});

test('公开最小接口的暂停和内部谱系导出使用同一笔上游异常', async t => {
  const http = await server(t);
  const packed = await http.submit('pack', await weighing(http), 'pack');
  assert.equal(packed.status, 201);
  const { entity: id, seq } = await packed.json();
  const test = await http.submit('test', { id, revision: seq, at: 615, inspected: 3,
    sample: 249, packGood: true, note: '内部成品抽样备注' }, 'test');
  assert.equal(test.status, 201);
  const tested = await test.json();
  const released = await http.submit('issue', { id, revision: tested.seq, at: 620, note: '内部负责人审批' }, 'issue');
  assert.equal(released.status, 201);
  const { code } = await released.json();
  const url = '/v1/trace/' + code;
  const before = await http.get(url);
  assert.equal(before.status, 200);
  assert.equal(before.headers.get('cache-control'), 'no-store');
  const label = await before.json();
  assert.equal(label.status, 'live');
  assert.equal(label.facts.weight, 6000);
  assert.equal(label.facts.origins.length, 2);
  const block = await review(http, 'L-101', 640, 91, '内部温度补检异常');
  assert.deepEqual(block.affected, [id]);
  const after = await (await http.get(url)).json();
  assert.equal(after.status, 'suspended');
  assert.deepEqual(after.facts, label.facts);
  assert.equal(after.digest, label.digest);
  assert.doesNotMatch(JSON.stringify(after), /内部温度|内部负责人|成品抽样备注/);
  const detail = await (await http.get('/v1/run/' + id)).json();
  assert.equal(detail.blockers[0].id, 'L-101');
  const graph = await (await http.get('/v1/run/' + id + '/graph')).json();
  assert.ok(graph.timeline.some(event => event.note === '内部温度补检异常' && event.affected));
  const exported = await http.get('/v1/run/' + id + '/audit.csv');
  assert.match(exported.headers.get('content-disposition'), /attachment; filename="audit-P-/);
  assert.match(await exported.text(), /内部温度补检异常/);
});

test('明确拒绝不对应的路径、方法、请求媒体和过长正文', async t => {
  const http = await server(t);
  assert.equal((await http.get('/v1/work/review')).status, 405);
  assert.equal((await http.get('/v1/trace/XT-AAAAAAAAAAAA')).status, 404);
  assert.equal((await http.get('/v1/trace/%2e%2e')).status, 404);
  assert.equal((await http.get('/v1/run/P-not-an-id')).status, 404);
  assert.equal((await http.get('/v1/receipt/L-101-R-999')).status, 404);
  assert.equal((await http.get('/v1/receipt/../x')).status, 404);
  for (const [body, media, status, code] of [
    ['{}', 'text/plain', 415, 'content_type'],
    ['{bad', 'application/json', 400, 'json'],
    ['null', 'application/json', 400, 'json'],
    ['[]', 'application/json', 400, 'json'],
    [JSON.stringify({ note: 'a'.repeat(25000) }), 'application/json', 413, 'too_large'],
  ]) {
    const result = await fetch(http.origin + '/v1/work/pack', {
      method: 'POST', headers: { 'Content-Type': media }, body,
    });
    assert.equal(result.status, status);
    assert.equal((await result.json()).code, code);
  }
  assert.equal((await lots(http)).length, 7);
});

test('凭证复查接口从确切证据暂停当前处置，单份凭据页可独立打开', async t => {
  const http = await server(t);
  await review(http, 'L-101', 505, 62, '最初北坡到货检查');
  await review(http, 'L-102', 510, 63, '最初河岔到货检查');
  const rows = await lots(http);
  const packed = await http.submit('pack', {
    label: '复查装箱', product: 'pear', at: 610, units: 24, kept: 1500, loss: 500,
    inputs: [
      { id: 'L-101', grams: 5000, revision: rows.find(row => row.id === 'L-101').revision },
      { id: 'L-102', grams: 3000, revision: rows.find(row => row.id === 'L-102').revision },
    ],
  }, 'pack-review');
  const { entity: id } = await packed.json();
  const tested = await http.submit('test', {
    id, revision: (await (await http.get('/v1/run/' + id)).json()).revision,
    at: 615, inspected: 3, sample: 249, packGood: true, note: '抽样',
  }, 'test-review');
  const released = await http.submit('issue', {
    id, revision: (await tested.json()).seq, at: 620, note: '放行',
  }, 'issue-review');
  const { code } = await released.json();
  const receipt = (await (await http.get('/v1/run/' + id)).json()).evidence[0].checks[0].receipt;
  assert.match(receipt, /^L-101-R-\d{3}$/);
  const before = await http.get('/v1/receipt/' + receipt);
  assert.equal(before.status, 200);
  assert.equal(before.headers.get('cache-control'), 'no-store');
  const view = await before.json();
  assert.equal(view.receipt.note, '最初北坡到货检查');
  assert.deepEqual(view.adoptions.map(item => item.decision), ['issued']);
  const dispute = await http.submit('dispute', { receipt, at: 640, note: '封签号码有误' }, 'dispute-1');
  assert.equal(dispute.status, 201);
  assert.deepEqual((await dispute.json()).affected, [id]);
  assert.equal((await (await http.get('/v1/trace/' + code)).json()).status, 'suspended');
  const blocked = await http.submit('restart', {
    id, revision: (await (await http.get('/v1/run/' + id)).json()).revision, at: 650, note: '试图恢复',
  }, 'restart-blocked');
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'evidence_dispute');
  await review(http, 'L-101', 660, 60, '独立补检合格');
  const replacement = (await lots(http)).find(row => row.id === 'L-101').review.receipt;
  const resolved = await http.submit('recheck', {
    receipt, at: 665, note: '换用补检凭证', replacement,
  }, 'recheck-1');
  assert.equal(resolved.status, 201);
  const after = await (await http.get('/v1/receipt/' + receipt)).json();
  assert.equal(after.disputes[0].status, 'cleared');
  assert.equal(after.adoptions[0].current, true);
  assert.equal(after.adoptions[0].challenged, false);
  // 凭证外壳路由直接返回应用外壳
  await mkdir(join(http.root), { recursive: true });
  await writeFile(join(http.root, 'index.html'), '<main>复查凭据外壳</main>');
  const shell = await http.get('/receipt/' + receipt);
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get('content-type'), /^text\/html/);
  assert.match(await shell.text(), /复查凭据外壳/);
});

test('公开路由直接打开外壳，哈希资源可缓存但工位及流水数据不作为静态路径', async t => {
  const http = await server(t);
  await mkdir(join(http.root, 'assets'));
  await Promise.all([
    writeFile(join(http.root, 'index.html'), '<main>联名品牌</main>'),
    writeFile(join(http.root, 'sheet.css'), 'main { color: darkgreen }'),
    writeFile(join(http.root, 'assets/app-abc123.js'), 'export const a = 1;'),
    writeFile(join(http.root, 'assets/lineage-worker.js'), 'self.onmessage = () => {}'),
    writeFile(join(http.root, 'workshop.sqlite3'), 'event data'),
  ]);
  const page = await http.get('/trace/XT-A0123456BCDE');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.match(await page.text(), /联名品牌/);
  const css = await http.get('/sheet.css');
  assert.match(css.headers.get('content-type'), /^text\/css/);
  const chunk = await http.get('/assets/app-abc123.js');
  assert.match(chunk.headers.get('cache-control'), /immutable/);
  assert.equal(chunk.headers.get('x-content-type-options'), 'nosniff');
  const worker = await http.get('/assets/lineage-worker.js');
  assert.equal(worker.headers.get('cache-control'), 'no-cache');
  assert.equal((await http.get('/workshop.sqlite3')).status, 404);
});
