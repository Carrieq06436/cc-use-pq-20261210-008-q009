import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditCsv } from '../plant/audit.js';
import { desk, choose, prepare, printed, review, action } from './fixtures.js';

function dispute(log, receipt, at, note = '封签号码登记有误', extra = {}) {
  return log.apply('dispute', 'dispute-' + receipt + '-' + at, { receipt, at, note, ...extra });
}

function recheck(log, receipt, at, note, replacement) {
  return log.apply('recheck', 'recheck-' + receipt + '-' + at, {
    receipt, at, note, ...(replacement ? { replacement } : {}),
  });
}

test('同分钟两份收检获得稳定凭证编号，编号在事件与重放中一致', t => {
  const log = desk(t);
  review(log, 'L-101', { at: 505, note: '同分钟第一份' });
  review(log, 'L-101', { at: 505, note: '同分钟第二份' });
  const first = log.receipt('L-101-R-001');
  const second = log.receipt('L-101-R-002');
  assert.equal(first.receipt.note, '同分钟第一份');
  assert.equal(second.receipt.note, '同分钟第二份');
  assert.equal(second.ledgerSize, 2);
  assert.equal(choose(log, 'L-101').review.receipt, 'L-101-R-002');
  assert.throws(() => log.receipt('L-101-R-003'), { code: 'missing' });
  assert.throws(() => log.receipt('L-999-R-001'), { code: 'missing' });
});

test('只对实际采用的凭证提异议才暂停，时间相邻未采用的凭证无影响', t => {
  const log = prepare(desk(t));
  review(log, 'L-101', { at: 508, note: '印码后才可能成为相邻项的额外收检' });
  const { code, id } = printed(log, 'adopt');
  const adopted = log.run(id).evidence[0].checks.find(c => c.id === 'L-101').receipt;
  const neighbor = 'L-101-R-001';
  assert.notEqual(adopted, neighbor);
  const quiet = dispute(log, neighbor, 640, '对未采用凭证有异议');
  assert.deepEqual(quiet.affected, []);
  assert.equal(log.trace(code).status, 'live');
  assert.equal(log.receipt(neighbor).adoptions.length, 0);
  const hit = dispute(log, adopted, 641, '封签号码有误');
  assert.deepEqual(hit.affected, [id]);
  assert.equal(log.trace(code).status, 'suspended');
  assert.deepEqual(log.run(id).blockers.map(b => b.receipt), [adopted]);
});

test('异议复查期间禁止印码与恢复，复查办妥且换用有效凭证后人工恢复，历史印码保留质疑标记', t => {
  const log = prepare(desk(t));
  const { code, id } = printed(log, 'flag');
  const adopted = log.run(id).evidence[0].checks.find(c => c.id === 'L-101').receipt;
  dispute(log, adopted, 640);
  assert.throws(() => action(log, id, 'restart', 645), { code: 'evidence_dispute' });
  // 同凭证重复异议被拒绝
  assert.throws(() => dispute(log, adopted, 646), { code: 'dispute_open' });
  // 复查时间早于异议被拒绝
  assert.throws(() => recheck(log, adopted, 639, '结论'), { code: 'chronology' });
  // 新的独立补检形成替代凭证
  review(log, 'L-101', { at: 650, measured: 60, note: '异议后独立补检' });
  const replacement = choose(log, 'L-101').review.receipt;
  assert.notEqual(replacement, adopted);
  recheck(log, adopted, 655, '确认换用新凭证', replacement);
  // 复查办妥后批次仍暂停，等待人工恢复
  assert.equal(log.trace(code).status, 'suspended');
  assert.equal(log.run(id).stop.awaitingRestart, true);
  // 历史印码依据永久保留“曾受质疑”，但不再处于复查中
  const oldBasis = log.run(id).evidence[0].checks.find(c => c.receipt === adopted);
  assert.equal(oldBasis.disputed, true);
  assert.equal(oldBasis.open, false);
  action(log, id, 'restart', 660, '凭复查结论恢复');
  assert.equal(log.trace(code).status, 'live');
  const order = log.run(id);
  assert.equal(order.evidence.length, 2);
  assert.equal(order.evidence[1].checks.find(c => c.id === 'L-101').receipt, replacement);
  assert.equal(order.evidence[0].checks.find(c => c.receipt === adopted).disputed, true);
  const view = log.receipt(adopted);
  assert.deepEqual(view.disputes.map(d => d.status), ['cleared']);
  assert.equal(view.disputes[0].replacement, replacement);
  assert.deepEqual(view.adoptions.map(a => [a.decision, a.current]), [['issued', false]]);
});

test('替代凭证必须更晚、同批次、无异常且未在复查', t => {
  const log = prepare(desk(t));
  const { id } = printed(log, 'replace');
  const adopted = log.run(id).evidence[0].checks.find(c => c.id === 'L-101').receipt;
  dispute(log, adopted, 640);
  assert.throws(() => recheck(log, adopted, 655, '不能自证', adopted), { code: 'receipt' });
  review(log, 'L-102', { at: 650, note: '别的原料凭证' });
  assert.throws(() => recheck(log, adopted, 656, '跨原料', 'L-102-R-002'), { code: 'receipt' });
  review(log, 'L-101', { at: 660, measured: 95, note: '带异常的补检' });
  const badReplacement = choose(log, 'L-101').review.receipt;
  assert.throws(() => recheck(log, adopted, 665, '异常凭证不可替代', badReplacement), { code: 'receipt' });
  review(log, 'L-101', { at: 670, measured: 60, note: '合格补检' });
  const good = choose(log, 'L-101').review.receipt;
  recheck(log, adopted, 675, '换用合格凭证', good);
  assert.equal(log.receipt(adopted).disputes[0].status, 'cleared');
  assert.throws(() => recheck(log, adopted, 680, '无进行中异议'), { code: 'dispute_state' });
});

test('后来的正常补检不掩盖原始异议，复查经办人仍能定位原始记录与采用办理', t => {
  const log = prepare(desk(t));
  const { id } = printed(log, 'traceable');
  const adopted = log.run(id).evidence[0].checks.find(c => c.id === 'L-101').receipt;
  dispute(log, adopted, 640, '现场发现封签号码有误');
  review(log, 'L-101', { at: 650, note: '后来一条正常补检' });
  const view = log.receipt(adopted);
  assert.equal(view.receipt.note, log.receipt(adopted).receipt.note);
  assert.equal(view.disputes[0].note, '现场发现封签号码有误');
  assert.equal(view.disputes[0].status, 'open');
  assert.ok(view.adoptions.some(a => a.run === id && a.decision === 'issued'));
  assert.equal(view.currentReceipt, choose(log, 'L-101').review.receipt);
});

test('凭证编号、异议与复查进入完整谱系和 CSV 台账', t => {
  const log = prepare(desk(t));
  const { id } = printed(log, 'csv');
  const adopted = log.run(id).evidence[0].checks.find(c => c.id === 'L-101').receipt;
  dispute(log, adopted, 640, '台账异议');
  const graph = log.graph(id);
  const disputeEvent = graph.timeline.find(e => e.type === 'disputed');
  assert.equal(disputeEvent.receipt, adopted);
  assert.equal(disputeEvent.open, true);
  const csv = auditCsv(graph);
  assert.match(csv, /凭证编号/);
  assert.match(csv, /复查中/);
  assert.ok(csv.includes(adopted));
  assert.ok(csv.includes('台账异议'));
});
