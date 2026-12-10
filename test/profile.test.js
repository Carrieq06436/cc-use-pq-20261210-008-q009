import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assemble } from '../measure/build.js';
import { classify, executed, largestShift, requestModules } from '../measure/aggregate.js';
import { groupHistory, layoutGraph } from '../web/lineage-layout.js';

test('真实构建按公开扫码、工位与谱系拆分，Worker 两构建均独立', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'trace-bundle-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { split, single } = await assemble(folder);
  const scan = split.windows.find(chunk => chunk.modules.includes('web/scan.js'));
  const desk = split.windows.find(chunk => chunk.modules.includes('web/review-desk.js'));
  const explorer = split.windows.find(chunk => chunk.modules.includes('web/lineage-pane.js'));
  const entry = split.windows.find(chunk => chunk.entry);
  assert.equal(new Set([scan.uri, desk.uri, explorer.uri, entry.uri]).size, 4);
  assert.ok(entry.lazy.includes(scan.uri));
  assert.ok(desk.lazy.includes(explorer.uri));
  assert.ok(!scan.dependencies.includes(desk.uri));
  assert.ok(!scan.modules.includes('web/lineage-layout.js'));
  assert.equal(single.windows.length, 1);
  assert.ok(single.windows[0].modules.includes('web/receiving.js'));
  assert.ok(!single.windows[0].modules.includes('web/lineage-layout.js'));
  assert.equal(split.background.uri, '/assets/lineage-worker.js');
  assert.equal(split.background.bytes, single.background.bytes);
  for (const model of [split, single]) {
    const html = await readFile(join(folder, model.mode, 'index.html'), 'utf8');
    assert.ok(html.includes(model.entry));
    assert.ok(!html.includes('__APP__'));
    for (const chunk of [...model.windows, model.background]) {
      const data = await readFile(join(folder, model.mode, chunk.uri));
      assert.equal(data.length, chunk.bytes);
      assert.ok(chunk.bytes > chunk.brotli);
    }
  }
});

test('谱系布局各来源独立排序并和加工总克数对齐', () => {
  const graph = {
    batch: { id: 'B', mass: 9000 },
    inputs: [
      { id: 'A', grams: 2000, remaining: 14000, township: '甲镇', source: '一组', currentState: 'accepted' },
      { id: 'C', grams: 7000, remaining: 8000, township: '乙镇', source: '三组', currentState: 'held' },
    ],
    outputs: [{ kind: '包装', grams: 7200 }, { kind: '副产留存', grams: 900 }, { kind: '过程损耗', grams: 900 }],
    timeline: [
      { id: 'C', seq: 34, affected: true }, { id: 'A', seq: 14 },
      { id: 'B', seq: 24 }, { id: 'C', seq: 4 }, { id: 'B', seq: 32 },
    ],
  };
  assert.deepEqual(groupHistory(graph.timeline).get('C').map(row => row.seq), [4, 34]);
  const model = layoutGraph(graph);
  assert.deepEqual(model.sources.map(source => source.id), ['C', 'A']);
  assert.equal(model.sources[0].balance, 8000);
  assert.equal(model.sources[0].state, 'held');
  assert.deepEqual(model.sources[0].entries.map(event => event.seq), [4, 34]);
  assert.deepEqual(model.outputs.map(out => out.share), [80, 10, 10]);
  assert.deepEqual(model.batchHistory.map(log => log.seq), [32, 24]);
  assert.equal(model.issueCount, 1);
});

test('测量按实际请求拆开脚本、业务和样式，保留零传输缓存命中', () => {
  const records = [
    { url: 'http://origin/assets/scan.js', encoded: 1320, transfer: 1620, duration: 23.37, initiator: 'script' },
    { url: 'http://origin/assets/app.js', encoded: 820, transfer: 0, duration: 1.464, initiator: 'script' },
    { url: 'http://origin/v1/trace/XT-123?check=1', encoded: 410, transfer: 710, duration: 46.1, initiator: 'fetch' },
    { url: 'http://origin/sheet.css', encoded: 451, transfer: 751, duration: 10, initiator: 'link' },
  ];
  const measured = classify(records);
  assert.equal(measured.scripts.bytes, 2140);
  assert.equal(measured.scripts.transfer, 1620);
  assert.equal(measured.data.items[0].path, '/v1/trace/XT-123');
  assert.equal(measured.data.items[0].source, 'fetch');
  assert.equal(measured.scripts.items[0].duration, 23.4);
  assert.equal(measured.staticFiles.bytes, 451);
  const manifest = { windows: [
    { uri: '/assets/scan.js', modules: ['web/scan.js'] },
    { uri: '/assets/app.js', modules: ['web/main.js'] },
    { uri: '/assets/never.js', modules: ['web/no.js'] },
  ] };
  assert.deepEqual(requestModules(measured.scripts, manifest), ['web/main.js', 'web/scan.js']);
});

test('执行覆盖只计应用脚本，布局位移按会话窗并扣除直接输入', () => {
  const data = [
    { url: 'http://origin/assets/reader.js', functions: [{ ranges: [{ count: 1 }] }, { ranges: [{ count: 0 }] }] },
    { url: 'http://origin/runner.js', functions: [{ ranges: [{ count: 6 }] }] },
  ];
  assert.deepEqual(executed(data), [{ path: '/assets/reader.js', functions: 2, entered: 1 }]);
  assert.equal(largestShift([
    { at: 7, score: 0.03, input: false },
    { at: 655, score: 0.04, input: false },
    { at: 700, score: 0.9, input: true },
    { at: 2002, score: 0.06, input: false },
  ]), .07);
  assert.equal(largestShift([{ at: 100, score: 5, input: true }]), 0);
});
