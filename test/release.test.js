import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createLog } from '../plant/logbook.js';
import { auditCsv } from '../plant/audit.js';
import { action, choose, desk, order, pack, prepare, printed, review, sample } from './fixtures.js';

test('包装放行要求成品和当前所有原料收检同时有效', t => {
  const log = prepare(desk(t));
  const id = pack(log);
  assert.throws(() => action(log, id, 'issue', 620), { code: 'state' });
  sample(log, id);
  review(log, 'L-101', { at: 615, measured: 81 });
  assert.equal(log.run(id).state, 'checked');
  assert.deepEqual(log.run(id).blockers.map(check => check.id), ['L-101']);
  assert.throws(() => action(log, id, 'issue', 620), { code: 'source_hold' });
  assert.equal(log.run(id).tag, undefined);
  review(log, 'L-101', { at: 630, measured: 71 });
  assert.throws(() => action(log, id, 'issue', 629), { code: 'chronology' });
  const { code } = action(log, id, 'issue', 635, '已查两批原料');
  assert.match(code, /^XT-[0-9A-F]{12}$/);
  const view = log.trace(code);
  assert.equal(view.status, 'live');
  assert.equal(view.facts.origins[0].receivedCheckAt, 630);
  assert.equal(view.facts.origins[1].receivedCheckAt, 507);
  assert.equal(view.digest, createHash('sha256').update(JSON.stringify(view.facts)).digest('hex'));
  assert.equal(Object.hasOwn(view.facts, 'test'), false);
  assert.doesNotMatch(JSON.stringify(view), /原料登记|分装台抽样记录|已查两批原料/);
  assert.throws(() => action(log, id, 'issue', 635), { code: 'state' });
});

test('原料异常向多份已印码产品传播而未相关产品保持有效', t => {
  const log = prepare(desk(t));
  const first = printed(log, 'a');
  const second = printed(log, 'b', { label: '同用一批原料' });
  review(log, 'L-201', { note: '疏核梅脯用料' });
  const plum = pack(log, 'c', {
    product: 'plum', label: '柳溪另批', units: 20, kept: 350, loss: 50,
    inputs: [{ id: 'L-201', grams: 4000, revision: choose(log, 'L-201').revision }],
  });
  sample(log, plum, { sample: 181 });
  const third = action(log, plum, 'issue', 620);
  const incident = review(log, 'L-101', { at: 645, sealed: false, note: '北坡补检' });
  assert.deepEqual(incident.affected, [first.id, second.id]);
  assert.equal(log.trace(first.code).status, 'suspended');
  assert.equal(log.trace(second.code).status, 'suspended');
  assert.equal(log.trace(third.code).status, 'live');
  assert.equal(log.run(first.id).stop.lot, 'L-101');
  assert.equal(choose(log, 'L-101').remaining, 3200);
  assert.deepEqual(choose(log, 'L-101').allocations.map(row => row.status), ['suspended', 'suspended']);
});

test('暂停后多原料仍可阻挡恢复，真正恢复保持原码事实和摘要', t => {
  const log = prepare(desk(t));
  const { code, id } = printed(log);
  const before = log.trace(code);
  review(log, 'L-101', { at: 633, measured: 120, note: '北坡补检问题' });
  const suspended = log.trace(code);
  assert.equal(suspended.status, 'suspended');
  assert.deepEqual(suspended.facts, before.facts);
  assert.equal(suspended.digest, before.digest);
  assert.throws(() => action(log, id, 'restart', 640), { code: 'source_hold' });
  review(log, 'L-102', { at: 643, sealed: false, note: '河岔封签复核' });
  review(log, 'L-101', { at: 650, measured: 70, note: '北坡复检通过' });
  assert.equal(log.trace(code).status, 'suspended');
  assert.deepEqual(log.run(id).blockers.map(x => x.id), ['L-102']);
  assert.throws(() => action(log, id, 'restart', 655), { code: 'source_hold' });
  review(log, 'L-102', { at: 658, measured: 67, note: '河岔复检通过' });
  assert.equal(log.trace(code).status, 'suspended');
  action(log, id, 'restart', 660, '两批人工复核，准许恢复');
  const again = log.trace(code);
  assert.equal(again.status, 'live');
  assert.equal(again.lastDecision, 660);
  assert.equal(again.digest, before.digest);
  assert.deepEqual(again.facts, before.facts);
  const incidents = log.graph(id).timeline.filter(event => event.affected);
  assert.deepEqual(incidents.map(x => x.id), ['L-101', 'L-102']);
  assert.equal(incidents[1].note, '河岔封签复核');
});

test('已撤回的印码仍可查，后续补检和重复放行无法回活', t => {
  const log = prepare(desk(t));
  const { code, id } = printed(log);
  const before = log.trace(code);
  action(log, id, 'withdraw', 631, '永久撤回有印码的记录');
  assert.equal(log.trace(code).status, 'withdrawn');
  assert.equal(log.trace(code).digest, before.digest);
  review(log, 'L-101', { at: 640, measured: 99 });
  assert.equal(log.trace(code).lastDecision, 631);
  assert.throws(() => sample(log, id, { at: 645 }), { code: 'already_issued' });
  assert.throws(() => action(log, id, 'withdraw', 642), { code: 'state' });
  assert.throws(() => action(log, id, 'restart', 644), { code: 'state' });
  assert.equal(log.history().filter(event => event.type === 'withdrawn').length, 1);
});

test('重启及同一个操作号重放均保存原始放行回执，失败请求不占号', t => {
  const directory = mkdtempSync(join(tmpdir(), 'local-plant-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'events.sqlite3');
  const first = prepare(createLog(path));
  const id = pack(first);
  const valid = order(first);
  assert.throws(() => first.apply('pack', 'retry', { ...valid, kept: 1300 }), { code: 'mass_balance' });
  const another = first.apply('pack', 'retry', valid);
  sample(first, id);
  const confirm = { id, at: 620, note: '定向放行手续', revision: first.run(id).revision };
  const issued = first.apply('issue', 'release-token', confirm);
  const before = first.trace(issued.code);
  first.close();
  const db = desk(t, path);
  const { revision, note, at } = confirm;
  assert.deepEqual(db.apply('issue', 'release-token', { note, at, revision, id }), issued);
  assert.throws(() => db.apply('issue', 'release-token', { ...confirm, at: 622 }), { code: 'receipt' });
  assert.equal(db.trace(issued.code).digest, before.digest);
  assert.equal(db.run(another.entity).state, 'prepared');
  assert.equal(db.history().filter(event => event.type === 'issued').length, 1);
  assert.equal(db.lots().length, 7);
});

test('导出完整业务凭据并保留分隔符与原位置', t => {
  const log = prepare(desk(t));
  const { id } = printed(log, 'export', { label: '=含逗号, "加工"' });
  review(log, 'L-102', { at: 640, measured: 95, note: '@异常, "处理"' });
  const graph = log.graph(id);
  assert.equal(graph.inputs[1].grams, 3000);
  assert.equal(graph.inputs[1].remaining, 6600);
  const csv = auditCsv(graph);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes(`"'=含逗号, ""加工"""`));
  assert.ok(csv.includes(`"'@异常, ""处理"""`));
  assert.match(csv, /"包装","6000"/);
  assert.match(csv, /"是"/);
  assert.ok(csv.endsWith('\r\n'));
});
