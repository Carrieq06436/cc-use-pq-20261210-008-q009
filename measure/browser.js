import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { workshop } from '../service.js';
import { chromium } from 'playwright-core';
import { launch, session } from './capture.js';
import { requestModules } from './aggregate.js';
import {
  audit, disposition, inspection, openReceipt, present, scale, scanState,
  settleRecheck, submitDispute, visit,
} from './operations.js';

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
      await inspection(operator, 'L-101', 512, 62, '北坡相邻未采用凭证', 'accepted');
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
    await staff.measureCold('内部批次页冷开与原签发入口', run, async coldPage => {
      await present(coldPage, label);
      await coldPage.getByRole('heading', { name: '原签发凭证与恢复依据' }).waitFor();
      await coldPage.getByRole('link', { name: /^L-101-R-/ }).first().waitFor();
    });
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

    const disputeReport = await staff.observePhase('凭证异议与复查', async () => {
      await operator.goto(run);
      await present(operator, label);
      await operator.locator('table').filter({ hasText: '当前依据' })
        .getByRole('link', { name: /^L-101-R-/ }).first().waitFor();
      const printedReceipt = 'L-101-R-002';
      const currentReceipt = 'L-101-R-004';
      const neighbor = 'L-101-R-001';
      // 一、时间相邻但从未被采用的凭证有异议：不影响任何处置
      const neighborView = await openReceipt(operator, neighbor);
      assert.equal(neighborView.adoptions.length, 0);
      await submitDispute(operator, neighbor, 700, '相邻未采用凭证的异议');
      await scanState(reader, 'live');
      // 二、原印码凭证被质疑，但后来的独立恢复已改用其他凭证：当前扫码仍可办理
      const printedView = await openReceipt(operator, printedReceipt);
      assert.ok(printedView.adoptions.some(item => item.decision === 'issued'));
      assert.ok(printedView.adoptions.every(item => item.current === false));
      await submitDispute(operator, printedReceipt, 705, '现场发现封签号码有误');
      await scanState(reader, 'live');
      await operator.goto(run);
      await present(operator, label);
      await operator.locator('.section-title [data-state=live]').waitFor();
      // 三、当前恢复所依据的凭证被质疑：先限制流通，复查并人工恢复后才放行
      const currentView = await openReceipt(operator, currentReceipt);
      assert.ok(currentView.adoptions.some(item => item.decision === 'resumed' && item.current));
      await submitDispute(operator, currentReceipt, 710, '当前恢复依据的凭证封签名核对不符');
      await scanState(reader, 'suspended');
      await operator.goto(run);
      await present(operator, label);
      await operator.locator('.section-title [data-state=suspended]').waitFor();
      await operator.getByText('复查中').first().waitFor();
      const blocked = operator.locator('details', { hasText: '确认恢复流通' });
      await blocked.getByLabel('现场分钟').fill('712');
      await blocked.getByLabel('办理凭证').fill('异议未解时尝试恢复');
      await blocked.getByRole('button', { name: '确认恢复流通' }).click();
      await blocked.getByText('正在复查，暂不能作为办理依据').waitFor();
      await visit(operator, '原料收检');
      await inspection(operator, 'L-101', 720, 59, '异议后的独立补检', 'accepted');
      const origin = operator.url().match(/^https?:\/\/[^/]+/)[0];
      const replacement = (await (await fetch(origin + '/v1/inventory')).json())
        .lots.find(item => item.id === 'L-101').review.receipt;
      await openReceipt(operator, currentReceipt);
      await settleRecheck(operator, 725, '确认替代凭证并办妥复查', replacement);
      await operator.goto(run);
      await present(operator, label);
      await operator.locator('.section-title [data-state=suspended]').waitFor();
      await disposition(operator, label, '确认恢复流通', 730, '凭复查结论恢复', 'live');
      await scanState(reader, 'live');
      // 复查经办人打开原印码凭证，仍能定位异议原始记录与采用过它的办理
      await operator.goto(new URL('/receipt/' + printedReceipt, operator.url()).href);
      await present(operator, printedReceipt);
      const printedPage = await operator.locator('main').innerText();
      assert.match(printedPage, /复查中/);
      assert.match(printedPage, /印码放行/);
      assert.match(printedPage, /现场发现封签号码有误/);
      await operator.goto(new URL('/receipt/' + currentReceipt, operator.url()).href);
      await present(operator, currentReceipt);
      const rechecked = await operator.locator('main').innerText();
      assert.match(rechecked, /已办妥复查/);
      assert.match(rechecked, /历史依据|依据受质疑/);
      return { printedReceipt, currentReceipt, neighbor, replacement };
    });
    statuses.push('dispute-checked');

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

  const coldBatch = split.staff.phases.find(phase => phase.name === '内部批次页冷开与原签发入口');
  const coldPayload = coldBatch.scripts.transfer + coldBatch.data.transfer;
  assert.ok(coldPayload <= 18 * 1024, '内部批次页冷开脚本与业务响应实传 ' + coldPayload + ' 字节超过 18 KiB');
  assert.ok(coldBatch.layoutShift <= 0.10, '批次页冷开 CLS ' + coldBatch.layoutShift + ' 超过 0.10');
  const batchModules = requestModules(coldBatch.scripts, manifests.split);
  assert.ok(batchModules.includes('web/review-desk.js'));
  assert.ok(!batchModules.includes('web/receipt.js'));
  assert.ok(!batchModules.some(path => /lineage/.test(path)));
  assert.equal(coldBatch.workers.length, 0);
  const disputePhase = split.staff.phases.find(phase => phase.name === '凭证异议与复查');
  assert.ok(disputePhase.layoutShift <= 0.10, '异议复查流程 CLS ' + disputePhase.layoutShift + ' 超过 0.10');
  const receiptTraffic = (disputePhase.apiRequests ?? []).filter(item => /^\/v1\/receipt\//.test(item.path));
  assert.ok(receiptTraffic.length >= 2, '异议阶段应至少打开两份复查凭据，实际 ' + receiptTraffic.length);
  assert.ok(receiptTraffic.every(item => item.transfer <= 8 * 1024),
    '单份复查凭据响应超过 8 KiB');
  assert.ok(requestModules(disputePhase.scripts, manifests.split).includes('web/receipt.js'));
  for (const profile of [split, single]) {
    const shifts = profile.staff.phases.map(phase => phase.name + '=' + phase.layoutShift);
    assert.ok(profile.staff.phases.every(phase => phase.layoutShift <= 0.10),
      '存在布局位移超标的阶段: ' + shifts.join(', '));
  }
  return {
    split: splitCold.scripts.bytes, splitTransfer: splitCold.scripts.transfer,
    single: singleCold.scripts.bytes, singleTransfer: singleCold.scripts.transfer,
    reduction: Math.round((1 - splitCold.scripts.bytes / singleCold.scripts.bytes) * 1000) / 10,
    scanJson: splitCold.data.bytes, lineageWorkerSource: manifests.split.background.bytes,
    coldBatchPayload: coldPayload, receiptMax: Math.max(...receiptTraffic.map(item => item.transfer)),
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
