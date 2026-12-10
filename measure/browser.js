import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { workshop } from '../service.js';
import { launch, session } from './capture.js';
import { requestModules } from './aggregate.js';
import { audit, disposition, inspection, present, scale, scanState, visit } from './operations.js';

async function bind(mode) {
  const server = workshop({ root: resolve('dist', mode) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

async function workflow(browser, mode) {
  const host = await bind(mode);
  const staff = await session(browser, false);
  const customer = await session(browser, true);
  const operator = staff.page;
  const reader = customer.page;
  const label = '北坡河岔联名试装';
  const statuses = [];
  try {
    await staff.observePhase('冷开加工工位', async () => {
      await operator.goto(host.origin);
      await present(operator, '加工批次');
      assert.match(await operator.locator('main').innerText(), /尚无加工记录/);
    }, true);
    const run = await staff.observePhase('收检后称重分装', async () => {
      await visit(operator, '原料收检');
      await inspection(operator, 'L-101', 508, 61, '北坡收货凭证', 'accepted');
      await inspection(operator, 'L-102', 510, 60, '河岔收货凭证', 'accepted');
      await visit(operator, '记录加工');
      return scale(operator, label);
    });
    const url = await staff.observePhase('成品复核与印码', async () => {
      await disposition(operator, label, '登记成品复核', 605, '样包过轻', 'failed', { sample: 241 });
      await disposition(operator, label, '登记成品复核', 612, '纠正后样包凭证', 'checked', { sample: 253 });
      await disposition(operator, label, '放行并生成查询码', 624, '区域品牌放行记录', 'live');
      const slug = await operator.getByRole('link', { name: /^XT-/ }).getAttribute('href');
      return host.origin + slug;
    });
    const first = await customer.observePhase('窄屏冷扫码', () => scanState(reader, 'live', url), true);
    statuses.push(first.state);
    await staff.observePhase('上游补检触发暂停', async () => {
      await visit(operator, '原料收检');
      await inspection(operator, 'L-101', 645, 96, '北坡补检发现温度异常', 'held');
      await visit(operator, '加工批次');
      await operator.getByRole('link', { name: label }).click();
      await present(operator, label);
      assert.equal(operator.url(), run);
      await operator.locator('.section-title [data-state=suspended]').waitFor();
    });
    const stopped = await customer.observePhase('同一查询码读取暂停', () => scanState(reader, 'suspended'), true);
    statuses.push(stopped.state);
    const csv = await staff.observePhase('按需展开谱系并导出', () => audit(operator));
    await staff.observePhase('原料复检后恢复放行', async () => {
      await visit(operator, '原料收检');
      await inspection(operator, 'L-101', 670, 59, '复检合格', 'accepted');
      await visit(operator, '加工批次');
      await operator.getByRole('link', { name: label }).click();
      await present(operator, label);
      await operator.locator('.section-title [data-state=suspended]').waitFor();
      await disposition(operator, label, '确认恢复流通', 680, '实物核查同意恢复', 'live');
    });
    const restored = await customer.observePhase('同码读取恢复', () => scanState(reader, 'live'), true);
    statuses.push(restored.state);
    assert.equal(restored.seal, first.seal);
    assert.equal(stopped.seal, first.seal);
    assert.equal(restored.frozen, first.frozen);
    assert.equal(stopped.frozen, first.frozen);
    const staffReport = await staff.report();
    const scanReport = await customer.report();
    assert.deepEqual(staffReport.errors, []);
    assert.deepEqual(scanReport.errors, []);
    assert.ok(staffReport.coverage.length && scanReport.coverage.length);
    assert.ok(scanReport.phases.every(phase => !phase.overflow && phase.workers.length === 0));
    return { staff: staffReport, scan: scanReport, result: { frozen: first.frozen, statuses, audit: csv } };
  } finally {
    await Promise.all([staff.stop(), customer.stop()]);
    await host.close();
  }
}

function assess(split, single, manifests) {
  assert.deepEqual(split.result, single.result);
  const splitCold = split.scan.phases[0];
  const singleCold = single.scan.phases[0];
  assert.ok(splitCold.scripts.bytes > 0 && splitCold.scripts.bytes < singleCold.scripts.bytes * 0.55);
  assert.equal(splitCold.data.items.length, 1);
  assert.match(splitCold.data.items[0].path, /^\/v1\/trace\//);
  const mobileModules = requestModules(splitCold.scripts, manifests.split);
  assert.ok(mobileModules.includes('web/scan.js'));
  assert.ok(!mobileModules.some(path => /receiving|bench|review-desk|lineage/.test(path)));
  const expanded = split.staff.phases.find(phase => phase.name === '按需展开谱系并导出');
  const earlier = split.staff.phases.slice(0, split.staff.phases.indexOf(expanded));
  assert.ok(earlier.every(phase => !phase.workers.length && !phase.data.items.some(item => item.path.endsWith('/graph'))));
  assert.deepEqual(expanded.workers, ['/assets/lineage-worker.js']);
  assert.ok(expanded.data.items.some(item => item.path.endsWith('/graph')));
  assert.ok(requestModules(expanded.scripts, manifests.split).includes('web/lineage-pane.js'));
  return {
    split: splitCold.scripts.bytes, splitTransfer: splitCold.scripts.transfer,
    single: singleCold.scripts.bytes, singleTransfer: singleCold.scripts.transfer,
    reduction: Math.round((1 - splitCold.scripts.bytes / singleCold.scripts.bytes) * 1000) / 10,
    scanJson: splitCold.data.bytes, lineageWorkerSource: manifests.split.background.bytes,
  };
}

function summarized({ result, ...profiles }) {
  return {
    ...profiles, states: result.statuses, auditSha256: createHash('sha256').update(result.audit).digest('hex'),
  };
}

const browser = await launch();
try {
  const manifests = Object.fromEntries(await Promise.all(['split', 'single'].map(async mode => [
    mode, JSON.parse(await readFile('dist/' + mode + '/manifest.json', 'utf8')),
  ])));
  const split = await workflow(browser, 'split');
  const single = await workflow(browser, 'single');
  console.log(JSON.stringify({
    chromium: browser.version(),
    narrow: { width: 390, height: 844, latencyMs: 64, download: 520000, cpu: 3 },
    coldScan: assess(split, single, manifests), split: summarized(split), single: summarized(single),
  }, null, 2));
} finally {
  await browser.close();
}
