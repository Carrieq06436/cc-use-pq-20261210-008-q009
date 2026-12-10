import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workshop } from '../service.js';
import { reviewScenarioSeed, TARGET_RUN_ID, LONG_LOT, REF } from '../plant/scenario.js';

async function scenarioServer(t) {
  const root = await mkdtemp(join(tmpdir(), 'trace-review-http-'));
  const service = workshop({ root, seed: reviewScenarioSeed() });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    service.closeAllConnections();
    await new Promise(resolve => service.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + service.address().port;
  return {
    origin,
    get: route => fetch(origin + route),
    submit: (action, input, token) => fetch(origin + '/v1/work/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Operation-Id': token },
      body: JSON.stringify(input),
    }),
  };
}

test('复查场景 HTTP：精确凭证、分页长账本、短台账与批次页紧凑投影', async t => {
  const http = await scenarioServer(t);

  const runRes = await http.get('/v1/run/' + TARGET_RUN_ID);
  assert.equal(runRes.status, 200);
  const run = await runRes.json();
  assert.equal(run.state, 'live');
  assert.equal(Object.hasOwn(run, 'checks'), false, 'HTTP 页面投影不下发完整 checks 快照');
  assert.equal(run.signings[0].credentials[0].seq, REF.designatedCredentialSeq);
  assert.equal(run.signings[1].credentials[0].seq, REF.restoreCredentialSeq);

  const credRes = await http.get('/v1/credential/' + LONG_LOT + '/' + REF.designatedCredentialSeq);
  assert.equal(credRes.status, 200);
  const cred = await credRes.json();
  assert.equal(cred.credential.sealNo, 'SF-7301');
  assert.deepEqual(cred.twins.map(twin => twin.seq), [REF.adjacentTwinSeq]);
  assert.deepEqual(cred.adoptions.map(link => link.seq), [REF.packedSeq, REF.issuedSeq]);
  assert.equal(cred.address, undefined); // 地址在 credential.address 字段内
  assert.equal(cred.credential.address, '#record/L-901/90');

  const aliased = await http.get('/v1/records/' + LONG_LOT + '/' + REF.designatedCredentialSeq);
  assert.equal(aliased.status, 200);

  const page = await (await http.get('/v1/lot/' + LONG_LOT + '/credentials?limit=20')).json();
  assert.equal(page.total, 210);
  assert.equal(page.items.length, 20);
  const ledger = await (await http.get('/v1/run/' + TARGET_RUN_ID + '/ledger')).json();
  assert.ok(ledger.items.length < 10);

  const missing = await http.get('/v1/credential/' + LONG_LOT + '/99999');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'credential_missing');
});

test('复查场景 HTTP：提交异议、复查案查询、别名路由与单份凭据下载', async t => {
  const http = await scenarioServer(t);

  const submitted = await http.submit('object', {
    credential: { lotId: LONG_LOT, seq: REF.designatedCredentialSeq },
    at: 830, reporter: '质检员', reason: '封签号码有误 SF-7301 应为 SF-7310', correctSeal: 'SF-7310',
  }, 'http-object-1');
  assert.equal(submitted.status, 201);
  const answer = await submitted.json();
  assert.match(answer.entity, /^R-[0-9a-f-]{36}$/);
  assert.deepEqual(answer.affected, [TARGET_RUN_ID]);
  const caseId = answer.entity;

  const list = await (await http.get('/v1/cases')).json();
  assert.equal(list.cases.length, 1);
  assert.equal(list.cases[0].id, caseId);
  const aliasList = await (await http.get('/v1/objections')).json();
  assert.equal(aliasList.cases[0].id, caseId);
  const detail = await (await http.get('/v1/review/' + caseId)).json();
  assert.equal(detail.status, 'filed');
  assert.equal(detail.credentialDetail.credential.seq, REF.designatedCredentialSeq);

  const started = await http.submit('recheck', {
    id: caseId, revision: detail.revision, at: 840,
    scope: { mode: 'print', runId: TARGET_RUN_ID, adoptionSeq: REF.issuedSeq }, note: '按原印码复查',
  }, 'http-recheck-1');
  assert.equal(started.status, 201);
  assert.deepEqual((await started.json()).restricted, []);

  const checking = await (await http.get('/v1/case/' + caseId)).json();
  const closed = await http.submit('close', {
    id: caseId, revision: checking.revision, at: 850, decision: 'basis_flagged',
    note: '当前按有效恢复办理，原印码标注质疑',
  }, 'http-close-1');
  assert.equal(closed.status, 201);
  assert.equal((await closed.json()).state, 'closed');

  const receiptRes = await http.get('/v1/case/' + caseId + '/credential');
  assert.equal(receiptRes.status, 200);
  assert.match(receiptRes.headers.get('content-disposition'), /attachment; filename="review-R-.*\.json"/);
  const receipt = await receiptRes.json();
  assert.equal(receipt.recordPath, '#record/L-901/90');
  assert.match(receipt.recordUrl, /^http:\/\/127\.0\.0\.1:\d+\/#record\/L-901\/90$/);
  assert.equal(receipt.decision, 'basis_flagged');

  // 同一操作号重放返回原回执。
  const replay = await http.submit('object', {
    credential: { lotId: LONG_LOT, seq: REF.designatedCredentialSeq },
    at: 830, reporter: '质检员', reason: '封签号码有误 SF-7301 应为 SF-7310', correctSeal: 'SF-7310',
  }, 'http-object-1');
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).entity, caseId);

  // 错误的凭证引用被拒绝且不记账。
  const bad = await http.submit('object', { credential: { lotId: LONG_LOT, seq: 424242 }, at: 831, reason: 'x' }, 'http-object-bad');
  assert.equal(bad.status, 404);
  assert.equal((await bad.json()).code, 'credential_missing');
});
