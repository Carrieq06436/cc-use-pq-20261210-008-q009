import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLog } from '../plant/logbook.js';
import { reviewScenarioSeed, TARGET_RUN_ID, TARGET_CODE, REF } from '../plant/scenario.js';
import { action, choose, desk, pack, prepare, printed, review, sample } from './fixtures.js';

function scenarioLog(t) {
  const log = createLog(':memory:', reviewScenarioSeed());
  t.after(() => log.close());
  return log;
}

function object(log, seq, options = {}) {
  const lotId = options.lotId ?? 'L-901';
  return log.apply('object', 'object-' + lotId + '-' + seq + '-' + Math.random().toString(36).slice(2, 8), {
    credential: { lotId, seq }, at: 830, reporter: '质检员',
    reason: '现场核对封签号码有误', ...options,
  });
}

test('长历史场景：单一原料 210 条收检、目标批次账本不足十条且关键序号可精确寻址', t => {
  const log = scenarioLog(t);
  const history = log.history();
  assert.equal(history.length, REF.lastSeq);
  assert.equal(history.filter(e => e.type === 'reviewed' && e.body.id === 'L-901').length, 210);
  const ledger = log.ledger(TARGET_RUN_ID);
  assert.ok(ledger.length < 10, '目标批次办理账本应不到十条，实际 ' + ledger.length);
  assert.deepEqual(ledger.map(e => e.type).sort(), ['issued', 'packed', 'resumed', 'tested'].sort());

  const designated = log.credential('L-901', REF.designatedCredentialSeq);
  assert.equal(designated.credential.sealNo, 'SF-7301');
  assert.deepEqual(designated.twins.map(twin => twin.seq), [REF.adjacentTwinSeq]);
  assert.deepEqual(designated.adoptions.map(link => link.seq), [REF.packedSeq, REF.issuedSeq]);
  const page = log.credentials('L-901', { limit: 20 });
  assert.equal(page.total, 210);
  assert.equal(page.items.length, 20);
  assert.equal(page.nextBefore, 203);
  const older = log.credentials('L-901', { limit: 20, before: page.nextBefore });
  assert.equal(older.items[0].seq, 202);
  assert.equal(older.items.at(-1).seq, 183);

  const run = log.run(TARGET_RUN_ID);
  assert.equal(run.state, 'live');
  assert.equal(run.tag, TARGET_CODE);
  assert.deepEqual(run.signings.map(s => [s.kind, s.credentials[0].seq]),
    [['issued', REF.designatedCredentialSeq], ['resumed', REF.restoreCredentialSeq]]);
  assert.equal(log.trace(TARGET_CODE).status, 'live');
  assert.equal(log.trace(TARGET_CODE).printBasis.challenged, false);
});

test('异议指向原印码采用的凭证：原印码永久标注受质疑，后来的独立恢复使当前扫码仍有效', t => {
  const log = scenarioLog(t);
  const filed = object(log, REF.designatedCredentialSeq, { reason: '凭证封签号码 SF-7301 与实物不符' });
  const caseId = filed.entity;
  assert.equal(filed.state, 'filed');
  assert.deepEqual(filed.affected, [TARGET_RUN_ID]);

  const ticket = log.case(caseId);
  assert.equal(ticket.status, 'filed');
  assert.deepEqual(ticket.currentBasisRunIds, []);
  assert.deepEqual(ticket.adoptions.map(link => link.type), ['packed', 'issued']);

  const run = log.run(TARGET_RUN_ID);
  const originalPrint = run.signings.find(s => s.kind === 'issued');
  assert.equal(originalPrint.credentials[0].challenge.caseId, caseId);
  assert.equal(run.signings.find(s => s.kind === 'resumed').credentials[0].challenge, null);
  const scan = log.trace(TARGET_CODE);
  assert.equal(scan.status, 'live');
  assert.equal(scan.printBasis.challenged, true);

  const opened = log.apply('recheck', 'recheck-' + caseId, {
    id: caseId, revision: ticket.revision, at: 840, handler: '复查经办人',
    scope: { mode: 'print', runId: TARGET_RUN_ID }, note: '按某一笔印码发起复查',
  });
  assert.deepEqual(opened.restricted, []);
  const checking = log.case(caseId);
  assert.equal(checking.status, 'checking');
  assert.equal(checking.recheck.items[0].signingKind, 'issued');
  assert.equal(checking.recheck.items[0].stillCurrent, false);
  assert.equal(log.run(TARGET_RUN_ID).state, 'live');

  const closed = log.apply('close', 'close-' + caseId, {
    id: caseId, revision: checking.revision, at: 850, decision: 'basis_flagged',
    note: '原印码依据受质疑并标注；当前按 670 独立恢复办理',
  });
  assert.equal(closed.state, 'closed');
  const done = log.case(caseId);
  assert.equal(done.decision, 'basis_flagged');
  assert.deepEqual(done.closed.findings.map(f => f.verdict), ['print_challenged']);
  // 原印码的质疑标注在办结后仍然保留。
  assert.equal(log.run(TARGET_RUN_ID).signings.find(s => s.kind === 'issued').credentials[0].challenge.decision,
    'basis_flagged');
  assert.equal(log.trace(TARGET_CODE).printBasis.challenged, true);
});

test('同一分钟相邻但未被采用的收检被异议时不影响任何处置，可直接办结不影响', t => {
  const log = scenarioLog(t);
  const filed = object(log, REF.adjacentTwinSeq, { lotId: 'L-901', reason: '同日第一次凭证也请核对' });
  assert.deepEqual(filed.affected ?? [], []);
  const ticket = log.case(filed.entity);
  assert.equal(ticket.adoptions.length, 0);
  assert.deepEqual(ticket.currentBasisRunIds, []);
  assert.equal(log.run(TARGET_RUN_ID).state, 'live');

  assert.throws(() => log.apply('recheck', 'rc-adj', {
    id: filed.entity, revision: ticket.revision, at: 840, scope: { mode: 'all' },
  }), { code: 'scope' });

  const closed = log.apply('close', 'close-adj', {
    id: filed.entity, revision: ticket.revision, at: 851, decision: 'no_effect',
    note: '仅时间相邻、未被任何办理采用，不影响当前处置',
  });
  assert.equal(closed.state, 'closed');
  assert.equal(log.run(TARGET_RUN_ID).state, 'live');
  const receipt = log.caseCredential(filed.entity, 'http://127.0.0.1:4188');
  assert.equal(receipt.recordPath, '#record/L-901/' + REF.adjacentTwinSeq);
  assert.match(receipt.recordUrl, /^http:\/\/127\.0\.0\.1:4188\/#record\/L-901\/89$/);
});

test('当前处置仍引用被异议凭证：先限制流通，确认另一份有效证据并办结后才能恢复', t => {
  const log = desk(t);
  prepare(log);
  const { code, id } = printed(log, 'challenge-live');
  const objectedSeq = choose(log, 'L-101').reviewSeq;
  assert.ok(objectedSeq > 0);

  const filed = log.apply('object', 'obj-current', {
    credential: { lotId: 'L-101', seq: objectedSeq }, at: 625, reason: '封签号码有误',
  });
  const caseId = filed.entity;
  assert.deepEqual(filed.affected, [id]);
  assert.equal(log.trace(code).status, 'live');

  const ticket = log.case(caseId);
  const started = log.apply('recheck', 'rc-current', {
    id: caseId, revision: ticket.revision, at: 630,
    scope: { mode: 'all' }, note: '核验全部采用办理',
  });
  assert.deepEqual(started.restricted, [id]);
  assert.equal(log.run(id).state, 'suspended');
  assert.equal(log.run(id).objectionHold.caseId, caseId);
  assert.equal(log.trace(code).status, 'suspended');

  // 案件未办结、限制未解除时，恢复被拦截。
  assert.throws(() => action(log, id, 'restart', 640, '试图直接恢复'), { code: 'objection_hold' });

  // 结论为准予恢复但没有确认有效证据，也不允许办结。
  const checking = log.case(caseId);
  assert.throws(() => log.apply('close', 'close-bad-evidence', {
    id: caseId, revision: checking.revision, at: 645, decision: 'restored', note: '空口恢复',
  }), { code: 'evidence' });

  // 另一份无异常的新收检凭证。
  const fresh = review(log, 'L-101', { at: 650, measured: 62, sealNo: 'SF-NEW-01', note: '异议后重新封签合格凭证' });
  const freshSeq = log.history().filter(e => e.type === 'reviewed' && e.body.id === 'L-101').at(-1).seq;
  assert.equal(freshSeq, choose(log, 'L-101').reviewSeq);
  assert.deepEqual(fresh.affected ?? [], []);

  const closed = log.apply('close', 'close-current', {
    id: caseId, revision: checking.revision, at: 655, decision: 'restored',
    evidence: ['L-101#' + freshSeq], note: '已核对新封签与新凭证，处置重新核验通过',
  });
  assert.equal(closed.state, 'closed');
  assert.equal(log.run(id).objectionHold ?? null, null);

  // 办结后使用新证据办理恢复；原码事实与摘要保持不变，原印码仍带质疑标记。
  const before = log.trace(code);
  action(log, id, 'restart', 660, '凭新凭证恢复流通');
  const after = log.trace(code);
  assert.equal(after.status, 'live');
  assert.equal(after.digest, before.digest);
  assert.deepEqual(after.facts, before.facts);
  assert.equal(after.printBasis.challenged, true);
  const issuedSigning = log.run(id).signings.find(s => s.kind === 'issued');
  assert.equal(issuedSigning.credentials[0].seq, objectedSeq);
  assert.equal(issuedSigning.credentials[0].challenge.decision, 'restored');
  const resumedSigning = log.run(id).signings.find(s => s.kind === 'resumed');
  assert.equal(resumedSigning.credentials[0].seq, freshSeq);
});

test('同一分钟两份收检只有被采用的那份进入签发依据，另一份的异议无波及', t => {
  const log = desk(t);
  review(log, 'L-201', { at: 520, measured: 60, sealNo: 'SF-MIN-A', note: '梅料同一分钟第一次凭证 A' });
  const twinA = choose(log, 'L-201').reviewSeq;
  review(log, 'L-201', { at: 520, measured: 61, sealNo: 'SF-MIN-B', note: '梅料同一分钟第二次凭证 B' });
  const twinB = choose(log, 'L-201').reviewSeq;
  assert.notEqual(twinA, twinB);

  const id = pack(log, 'plum-twins', {
    product: 'plum', label: '梅脯同分钟核对批', units: 20, kept: 350, loss: 50,
    inputs: [{ id: 'L-201', grams: 4000, revision: choose(log, 'L-201').revision }],
  });
  sample(log, id, { sample: 181 });
  const { code } = action(log, id, 'issue', 620, '采用第二次凭证 B 印码');

  const againstA = object(log, twinA, { lotId: 'L-201', reason: '第一次凭证封签疑问' });
  assert.deepEqual(againstA.affected ?? [], []);
  const caseA = log.case(againstA.entity);
  assert.equal(caseA.adoptions.length, 0);
  assert.equal(log.run(id).state, 'live');
  assert.equal(log.trace(code).status, 'live');

  const againstB = object(log, twinB, { lotId: 'L-201', reason: '实际采用的 B 凭证封签号码错误' });
  assert.deepEqual(againstB.affected, [id]);
  const caseB = log.case(againstB.entity);
  assert.deepEqual(caseB.adoptions.map(a => a.type), ['packed', 'issued']);
  assert.equal(log.trace(code).printBasis.challenged, true);

  // 对 A 的异议办结不影响批次；对 B 的复查按印码发起并限制。
  log.apply('close', 'close-A', {
    id: caseA.id, revision: caseA.revision, at: 625, decision: 'no_effect', note: 'A 未被采用',
  });
  const rc = log.apply('recheck', 'rc-B', {
    id: caseB.id, revision: caseB.revision, at: 630, scope: { mode: 'print', runId: id },
  });
  assert.deepEqual(rc.restricted, [id]);
  assert.equal(log.run(id).state, 'suspended');
});

test('异议与复查记录进入批次完整谱系台账和 CSV，交班台账不丢案件', async t => {
  const { auditCsv } = await import('../plant/audit.js');
  const log = scenarioLog(t);
  const filed = object(log, REF.designatedCredentialSeq);
  const caseId = filed.entity;
  const ticket = log.case(caseId);
  log.apply('recheck', 'rc-csv', { id: caseId, revision: ticket.revision, at: 840, scope: { mode: 'all' } });
  const checking = log.case(caseId);
  log.apply('close', 'close-csv', {
    id: caseId, revision: checking.revision, at: 850, decision: 'basis_flagged', note: '台账留痕：原印码依据受质疑',
  });
  const graph = log.graph(TARGET_RUN_ID);
  const types = graph.timeline.map(e => e.type);
  assert.ok(types.includes('objection'));
  assert.ok(types.includes('recheck_started'));
  assert.ok(types.includes('review_closed'));
  const csv = auditCsv(graph);
  assert.match(csv, /凭证异议/);
  assert.match(csv, /发起复查/);
  assert.match(csv, /复查办结/);
  assert.match(csv, /台账留痕/);
  const ledger = log.ledger(TARGET_RUN_ID);
  assert.ok(ledger.some(e => e.type === 'objection' && e.decision === null));
  assert.ok(ledger.some(e => e.type === 'review_closed' && e.decision === 'basis_flagged'));
});
