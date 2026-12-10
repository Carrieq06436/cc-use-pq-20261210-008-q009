import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kilos, temperature, clock } from '../plant/rules.js';
import { choose, desk, order, pack, prepare, review, sample } from './fixtures.js';

test('只允许完成收检并处于可用状态的原料参与分装', t => {
  const log = desk(t);
  const pending = order(log);
  assert.throws(() => log.apply('pack', 'pending', pending), { code: 'source_hold' });
  assert.equal(log.board().length, 0);
  assert.equal(choose(log, 'L-101').remaining, 13200);
  review(log, 'L-101', { sealed: false, measured: 20 });
  assert.equal(choose(log, 'L-101').state, 'held');
  assert.match(choose(log, 'L-101').review.issues.join(), /封签异常/);
  assert.throws(() => log.apply('pack', 'hold', order(log)), { code: 'source_hold' });
  assert.equal(log.history().filter(row => row.type === 'packed').length, 0);
  assert.throws(() => review(log, 'L-101', { at: 450 }), { code: 'chronology' });
  assert.equal(choose(log, 'L-101').review.at, 515);
});

test('按产品分别应用模拟原料上限，阈值等号允许、下一单位暂停', t => {
  const log = desk(t);
  review(log, 'L-101', { measured: 80, note: '梨的到货温度刚好' });
  review(log, 'L-201', { measured: 65, note: '梅的到货温度刚好' });
  assert.equal(choose(log, 'L-101').state, 'accepted');
  assert.equal(choose(log, 'L-201').state, 'accepted');
  review(log, 'L-201', { measured: 66, at: 540, note: '稍有升温' });
  assert.equal(choose(log, 'L-201').state, 'held');
  assert.equal(choose(log, 'L-101').state, 'accepted');
  assert.match(choose(log, 'L-201').review.issues[0], /上限/);
  assert.equal(temperature(66), '6.6 ℃');
  assert.equal(clock(540), '09:00');
});

test('加工按整数克守恒，分开保存包装净重、副产和工艺损耗', t => {
  const log = prepare(desk(t));
  const id = pack(log);
  const row = log.run(id);
  assert.equal(row.product, 'pear');
  assert.equal(row.total, 8000);
  assert.equal(row.net, 6000);
  assert.equal(row.kept, 1500);
  assert.equal(row.loss, 500);
  assert.equal(row.inputs.length, 2);
  assert.deepEqual(row.checks.map(check => check.review.at), [505, 507]);
  assert.equal(choose(log, 'L-101').remaining, 8200);
  assert.equal(choose(log, 'L-102').remaining, 6600);
  assert.equal(kilos(row.total), '8 kg');
  assert.deepEqual(choose(log, 'L-101').allocations, [{
    id, label: '青桥一号', grams: 5000, status: 'prepared', printed: false,
  }]);
});

test('不平账、负数、超损耗和重复原料任一条件失败均不记账', t => {
  const log = prepare(desk(t));
  const entries = order(log).inputs;
  for (const [changes, expected] of [
    [{ kept: 1499 }, 'mass_balance'],
    [{ kept: 0, loss: 2000 }, 'yield_limit'],
    [{ loss: -1 }, 'range'],
    [{ units: 23.5 }, 'range'],
    [{ inputs: [entries[0], entries[0]] }, 'duplicates'],
    [{ inputs: [{ ...entries[0], grams: 13201 }] }, 'stock'],
    [{ inputs: [] }, 'inputs'],
    [{ label: '  \n' }, 'text'],
    [{ at: 499 }, 'chronology'],
    [{ product: 'hasOwnProperty' }, 'product'],
  ]) {
    assert.throws(() => log.apply('pack', 'failed', order(log, changes)), { code: expected });
    assert.equal(log.board().length, 0);
    assert.equal(choose(log, 'L-101').remaining, 13200);
    assert.equal(choose(log, 'L-102').remaining, 9600);
  }
  const mismatch = order(log, { inputs: [...entries, { id: 'L-203', revision: choose(log, 'L-203').revision, grams: 10 }] });
  assert.throws(() => log.apply('pack', 'wrong-fruit', mismatch), { code: 'product_mismatch' });
});

test('并发记录使用原料版本，不相关原料的新收检不废弃当前称重', t => {
  const log = prepare(desk(t));
  const original = order(log);
  review(log, 'L-201', { at: 520 });
  const first = log.apply('pack', 'original', original);
  assert.equal(first.state, 'prepared');
  const currentFirst = choose(log, 'L-101');
  assert.equal(currentFirst.remaining, 8200);
  assert.throws(() => log.apply('pack', 'compete', { ...original, label: '并发试装' }), { code: 'revision' });
  assert.equal(log.board().length, 1);
  const fresh = order(log, { label: '改用新余量' });
  const second = log.apply('pack', 'compete', fresh);
  assert.equal(second.state, 'prepared');
  assert.equal(choose(log, 'L-101').remaining, 3200);
  assert.equal(choose(log, 'L-102').remaining, 3600);
  assert.equal(log.board().length, 2);
});

test('成品抽样可失败后再经处理复核，保留两次互相独立的证据', t => {
  const log = prepare(desk(t));
  const id = pack(log);
  assert.throws(() => sample(log, id, { inspected: 25 }), { code: 'range' });
  assert.equal(log.run(id).state, 'prepared');
  const bad = sample(log, id, { sample: 241, packGood: false, note: '发现单包低重且封装异常' });
  assert.equal(bad.state, 'failed');
  assert.equal(log.run(id).test.issues.length, 2);
  assert.throws(() => sample(log, id, { at: 598 }), { code: 'chronology' });
  const next = sample(log, id, { at: 614, sample: 242, note: '重称合格' });
  assert.equal(next.state, 'checked');
  assert.equal(log.run(id).test.issues.length, 0);
  const timeline = log.graph(id).timeline.filter(event => event.type === 'tested');
  assert.deepEqual(timeline.map(event => event.note), ['发现单包低重且封装异常', '重称合格']);
  assert.deepEqual(timeline.map(event => event.issues.length), [2, 0]);
});
