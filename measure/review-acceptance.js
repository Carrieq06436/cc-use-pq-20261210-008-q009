// 凭证异议/复查任务的实测验收：
// 两个冷 Chromium 窄屏限速窗口（访问窗口=交班凭证地址；检查窗口=质检员批次页），
// 对照不到十条的批次账本与单一原料 210 条账本，校验 18 KiB / 8 KiB 实传预算与 CLS 0.10。
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { workshop } from '../service.js';
import { launch, session } from './capture.js';
import { reviewScenarioSeed, TARGET_RUN_ID, LONG_LOT, REF, TARGET_CODE } from '../plant/scenario.js';

const KIB = 1024;
const PAGE_BUDGET = 18 * KIB;       // 进入批次页至当前处置+原签发凭证入口：脚本+业务响应实传
const CHECK_BUDGET = 8 * KIB;       // 定位指定凭证并提交复查：新增业务响应
const CLS_LIMIT = 0.10;

async function bind() {
  const server = workshop({ root: resolve('dist', 'split'), database: ':memory:', seed: reviewScenarioSeed() });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(done => { server.closeAllConnections(); server.close(done); }),
  };
}

function phaseBrief(phase) {
  return {
    name: phase.name, elapsedMs: phase.elapsedMs, layoutShift: phase.layoutShift, overflow: phase.overflow,
    workers: phase.workers,
    scripts: { bytes: phase.scripts.bytes, transfer: phase.scripts.transfer, items: phase.scripts.items },
    data: { bytes: phase.data.bytes, transfer: phase.data.transfer, items: phase.data.items },
    staticFiles: { bytes: phase.staticFiles.bytes, transfer: phase.staticFiles.transfer },
  };
}

async function runPhase(sess, name, step, fullNavigation = false) {
  const answer = await sess.observePhase(name, step, fullNavigation);
  const phase = sess.phases[sess.phases.length - 1];
  return { answer, phase };
}

async function api(origin, method, route, body, token) {
  const res = await fetch(origin + route, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Operation-Id': token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, payload: await res.json() };
}

const host = await bind();
const browser = await launch();
const access = await session(browser, true);    // 访问窗口：接手人凭凭证地址找原记录
const inspect = await session(browser, true);  // 检查窗口：质检员打开待复查批次页并提交异议
const report = {
  chromium: browser.version(),
  narrow: { width: 390, height: 844, latencyMs: 64, downloadThroughput: 520000, cpuThrottling: 3 },
  budgets: { pageTransferMax: PAGE_BUDGET, checkDataTransferMax: CHECK_BUDGET, clsMax: CLS_LIMIT },
  windows: {}, checks: [],
};
function check(name, ok, detail) {
  report.checks.push({ name, ok: Boolean(ok), detail: detail ?? null });
  assert.ok(ok, name + (detail ? ' :: ' + JSON.stringify(detail) : ''));
}

let caseId = null;
try {
  // ── 检查窗口 · 第一段：冷开内部批次页，直到当前处置与原签发凭证入口可用 ──
  const page = inspect.page;
  const pageRun = await runPhase(inspect, '检查窗口·冷开批次页至当前处置与原签发凭证入口', async () => {
    await page.goto(host.origin + '/#run/' + TARGET_RUN_ID, { waitUntil: 'load' });
    await page.getByRole('heading', { name: '长青封签核对试装批次', exact: true }).waitFor();
    await page.locator('.section-title [data-state="live"]').waitFor();
    await page.locator('a[href="#record/L-901/90"]').first().waitFor();
    await page.locator('main[aria-busy="false"]').waitFor();
    return { url: page.url() };
  }, true);
  const pagePhase = pageRun.phase;
  report.windows.inspectPage = phaseBrief(pagePhase);
  const pageTransfer = pagePhase.scripts.transfer + pagePhase.data.transfer;
  check('批次页脚本+业务响应实传 ≤ 18 KiB', pageTransfer <= PAGE_BUDGET,
    { transfer: pageTransfer, limit: PAGE_BUDGET,
      encoded: pagePhase.scripts.bytes + pagePhase.data.bytes,
      scriptsTransfer: pagePhase.scripts.transfer, dataTransfer: pagePhase.data.transfer });
  check('批次页 CLS ≤ 0.10', pagePhase.layoutShift <= CLS_LIMIT, { cls: pagePhase.layoutShift });
  check('批次页窄屏无横向溢出', pagePhase.overflow === false);
  const pageJs = pagePhase.scripts.items.map(item => item.path);
  check('首屏只加载入口与批次台分块（复查/凭证/谱系分块懒加载）',
    pageJs.some(p => p.includes('/app-')) && pageJs.some(p => p.includes('/review-desk-'))
      && pageJs.some(p => p.includes('/request-'))
      && !pageJs.some(p => /\/assets\/(record|review|lineage-pane)-[a-f0-9]+\.js$/.test(p)), pageJs);
  const pageData = pagePhase.data.items.map(item => item.path);
  check('首屏只有批次工单一个业务响应', pageData.length === 1
    && pageData[0].includes('/v1/run/' + TARGET_RUN_ID), pageData);

  // ── 检查窗口 · 第二段：从该页查到指定凭证并提交复查（新增业务响应 ≤ 8 KiB）──
  const checkRun = await runPhase(inspect, '检查窗口·定位指定凭证并提交复查', async () => {
    await page.locator('a[href="#record/L-901/90"]').first().click();
    await page.getByRole('heading', { name: /原始收检凭证 L-901 #90/ }).waitFor();
    await page.locator('[data-seal-no]').filter({ hasText: 'SF-7301' }).first().waitFor();
    await page.getByLabel(/异议理由/).fill('现场核对封签号码有误：凭证里记的封签号码是 SF-7301，实物封签应为 SF-7310。');
    await page.getByLabel(/封签号码应为/).fill('SF-7310');
    await page.getByRole('button', { name: '提交凭证异议' }).click();
    await page.locator('a[href^="#review/R-"]').first().waitFor();
    const href = await page.locator('a[href^="#review/R-"]').first().getAttribute('href');
    return { caseHref: href };
  });
  const checkPhase = checkRun.phase;
  report.windows.inspectCheck = phaseBrief(checkPhase);
  caseId = checkRun.answer.caseHref.split('/').pop();
  check('提交后得到复查案号', /^R-[0-9a-f-]{36}$/.test(caseId), caseId);
  const checkDataTransfer = checkPhase.data.transfer;
  check('凭证查询+提交的新增业务响应实传 ≤ 8 KiB', checkDataTransfer <= CHECK_BUDGET,
    { transfer: checkDataTransfer, limit: CHECK_BUDGET, encoded: checkPhase.data.bytes,
      items: checkPhase.data.items.map(i => ({ path: i.path, transfer: i.transfer })) });
  check('检查段 CLS ≤ 0.10', checkPhase.layoutShift <= CLS_LIMIT, { cls: checkPhase.layoutShift });
  check('检查段窄屏无横向溢出', checkPhase.overflow === false);
  const checkPaths = checkPhase.data.items.map(item => item.path);
  check('检查段含确切凭证查询与异议提交',
    checkPaths.some(p => p === '/v1/credential/L-901/90')
      && checkPaths.some(p => p === '/v1/work/object'), checkPaths);

  // ── 检查窗口 · 经办人按原印码发起复查并办结（预算外的完整业务闭环）──
  const handlerRun = await runPhase(inspect, '检查窗口·经办人按原印码发起复查并办结', async () => {
    await page.locator('a[href^="#review/R-"]').first().click();
    await page.getByRole('heading', { name: /凭证复查案/ }).waitFor();
    await page.getByRole('button', { name: '从确切证据发起复查' }).waitFor();
    await page.locator('select[name="scope"]').selectOption({ value: 'item:' + TARGET_RUN_ID + ':' + REF.issuedSeq });
    await page.getByLabel('复查说明').fill('按原印码 #93 发起复查，沿采用链核验处置依据');
    await page.getByRole('button', { name: '从确切证据发起复查' }).click();
    await page.locator('.case-badge[data-tone="checking"]').waitFor();
    await page.getByRole('button', { name: '办结复查并记录处置结论' }).waitFor();
    await page.locator('select[name="decision"]').selectOption('basis_flagged');
    await page.getByLabel('办结说明').fill('原印码依据受质疑并永久标注；后来的独立恢复采用 SF-9001，当前扫码按有效恢复办理。');
    await page.getByRole('button', { name: '办结复查并记录处置结论' }).click();
    await page.locator('.case-badge[data-tone="closed"]').waitFor();
    await page.getByText('原印码依据受质疑，当前按有效恢复办理').waitFor();
  });
  report.windows.inspectHandler = phaseBrief(handlerRun.phase);
  check('复查闭环 CLS ≤ 0.10', handlerRun.phase.layoutShift <= CLS_LIMIT, { cls: handlerRun.phase.layoutShift });

  // ── 检查窗口 · 回批次页核对标注，再看公开扫码仍按有效恢复 ──
  const backRun = await runPhase(inspect, '检查窗口·回批次页核对标注与公开扫码', async () => {
    await page.goto(host.origin + '/#run/' + TARGET_RUN_ID, { waitUntil: 'load' });
    await page.locator('.section-title [data-state="live"]').waitFor();
    const row = page.getByRole('table', { name: '签发与恢复实际采用的凭证' }).getByRole('row').filter({ hasText: '#90' });
    await row.locator('[data-tone="challenge"]').waitFor();
    await page.locator('a[href="#record/L-901/90"]').first().waitFor();
    await page.goto(host.origin + '/trace/' + TARGET_CODE, { waitUntil: 'load' });
    await page.getByRole('heading', { name: '青桥梨干' }).waitFor();
    await page.locator('.section-title [data-state="live"]').waitFor();
    await page.getByText('原签发依据曾被提出凭证异议').waitFor();
  }, true);
  report.windows.inspectBack = phaseBrief(backRun.phase);
  check('回页可见原印码质疑标注，公开扫码 live 且有质疑提示', backRun.phase.layoutShift <= CLS_LIMIT,
    { cls: backRun.phase.layoutShift });

  // ── 访问窗口：督查把凭证地址交给另一班，冷开地址在 210 条历史中直达当时记录 ──
  const accessPage = access.page;
  const handoverRun = await runPhase(access, '访问窗口·凭凭证地址在长历史中打开原记录', async () => {
    await accessPage.goto(host.origin + '/#record/' + LONG_LOT + '/' + REF.designatedCredentialSeq, { waitUntil: 'load' });
    await accessPage.getByRole('heading', { name: /原始收检凭证 L-901 #90/ }).waitFor();
    await accessPage.locator('[data-seal-no]').filter({ hasText: 'SF-7301' }).first().waitFor();
    await accessPage.getByText('SF-7302').first().waitFor();
    await accessPage.getByRole('link', { name: /长青封签核对试装批次/ }).first().waitFor();
  }, true);
  const handoverPhase = handoverRun.phase;
  report.windows.accessHandover = phaseBrief(handoverPhase);
  check('交班地址直达指定凭证（含同分钟相邻凭证与采用链）', true);
  check('访问窗口 CLS ≤ 0.10', handoverPhase.layoutShift <= CLS_LIMIT, { cls: handoverPhase.layoutShift });
  check('访问窗口窄屏无横向溢出', handoverPhase.overflow === false);
  const handoverData = handoverPhase.data.items.map(i => i.path);
  check('地址解析走确切凭证接口', handoverData.some(p => p === '/v1/credential/L-901/90'), handoverData);

  // ── 同法对照之一：210 条原料账本分页（与批次台账同一张表组件）──
  const longRun = await runPhase(access, '对照·单一原料 210 条账本分页加载', async () => {
    await accessPage.getByRole('button', { name: '展开该原料完整收检账本' }).click();
    const table = accessPage.getByRole('table', { name: /原料 L-901 收检账本（共 210 条/ });
    await table.waitFor();
    assert.equal(await table.getByRole('row').count(), 21); // 表头 + 20 行
    await accessPage.getByRole('button', { name: '加载更早的收检记录' }).click();
    const more = accessPage.getByRole('table', { name: /已载 40/ });
    await more.waitFor();
    assert.equal(await more.getByRole('row').count(), 41);
  });
  report.windows.accessLongLedger = phaseBrief(longRun.phase);
  check('长账本首屏 20 行、翻页后 40 行（总量 210）', longRun.phase.layoutShift <= CLS_LIMIT,
    { cls: longRun.phase.layoutShift });

  // ── 同法对照之二：不到十条的批次办理账本经谱系 Worker 渲染 ──
  const shortRun = await runPhase(access, '对照·目标批次不到十条账本展开谱系', async () => {
    await accessPage.goto(host.origin + '/#run/' + TARGET_RUN_ID, { waitUntil: 'load' });
    await accessPage.getByRole('heading', { name: '长青封签核对试装批次', exact: true }).waitFor();
    const worker = accessPage.waitForEvent('worker');
    await accessPage.getByRole('button', { name: '展开批次谱系' }).click();
    assert.match((await worker).url(), /\/assets\/lineage-worker\.js$/);
    const batchLog = accessPage.getByRole('table', { name: '分装与流通办理' });
    await batchLog.waitFor();
    const rows = await batchLog.getByRole('row').count();
    assert.ok(rows <= 10, '批次账本应不到十条（含表头 ' + rows + ' 行）');
    await accessPage.getByLabel('选择原料证据').selectOption(LONG_LOT);
    await accessPage.getByRole('table', { name: /原料 L-901/ }).waitFor();
  }, true);
  report.windows.accessShortLedger = phaseBrief(shortRun.phase);
  check('短批次账本经同一台账方法渲染且 Worker 启动',
    shortRun.phase.workers.includes('/assets/lineage-worker.js')
      && shortRun.phase.layoutShift <= CLS_LIMIT,
    { cls: shortRun.phase.layoutShift, workers: shortRun.phase.workers });

  // ── 接口侧补验：未被采用的同分钟相邻凭证异议无波及、可直接办结 ──
  const adjacent = await api(host.origin, 'POST', '/v1/work/object', {
    credential: { lotId: LONG_LOT, seq: REF.adjacentTwinSeq }, at: 831,
    reporter: '质检员', reason: '同一分钟相邻的第一次凭证也请核对',
  }, 'review-accept-adjacent');
  check('相邻凭证异议提交 201', adjacent.status === 201, adjacent.payload);
  const adjacentId = adjacent.payload.entity;
  const adjacentCase = await api(host.origin, 'GET', '/v1/case/' + adjacentId);
  check('相邻凭证无采用链、当前依据为空', adjacentCase.payload.adoptions.length === 0
    && adjacentCase.payload.currentBasisRunIds.length === 0);
  const badRecheck = await api(host.origin, 'POST', '/v1/work/recheck', {
    id: adjacentId, revision: adjacentCase.payload.revision, at: 840, scope: { mode: 'all' },
  }, 'review-accept-adjacent-rc');
  check('未采用凭证发起处置复查被拒绝（scope）',
    badRecheck.status === 400 && badRecheck.payload.code === 'scope', badRecheck.payload);
  const closedAdj = await api(host.origin, 'POST', '/v1/work/close', {
    id: adjacentId, revision: adjacentCase.payload.revision, at: 851,
    decision: 'no_effect', note: '仅时间相邻、未被采用，不影响当前处置',
  }, 'review-accept-adjacent-close');
  check('相邻凭证案件直接办结 no_effect',
    closedAdj.status === 201 && closedAdj.payload.state === 'closed', closedAdj.payload);
  const receiptRes = await fetch(host.origin + '/v1/case/' + caseId + '/credential');
  const receiptJson = await receiptRes.json();
  check('单份复查凭据可下载且内含项目内原记录地址',
    receiptRes.headers.get('content-disposition')?.includes('attachment')
    && receiptJson.recordPath === '#record/L-901/90'
    && receiptJson.recordUrl === host.origin + '/#record/L-901/90',
    { disposition: receiptRes.headers.get('content-disposition'), recordUrl: receiptJson.recordUrl });

  // 两个窗口的页面错误必须为空。
  const inspectReport = await inspect.report();
  const accessReport = await access.report();
  check('检查窗口无页面脚本错误', inspectReport.errors.length === 0, inspectReport.errors);
  check('访问窗口无页面脚本错误', accessReport.errors.length === 0, accessReport.errors);
  report.errors = { inspect: inspectReport.errors, access: accessReport.errors };
  report.coverage = {
    inspectExecuted: inspectReport.coverage.filter(c => c.entered > 0).map(c => c.path),
    accessExecuted: accessReport.coverage.filter(c => c.entered > 0).map(c => c.path),
  };

  await mkdir('var', { recursive: true });
  await writeFile('var/review-report.json', JSON.stringify(report, null, 2) + '\n');

  const summary = {
    caseId,
    page: { transfer: pageTransfer, budget: PAGE_BUDGET, cls: pagePhase.layoutShift,
      scriptsTransfer: pagePhase.scripts.transfer, dataTransfer: pagePhase.data.transfer,
      scriptsItems: pagePhase.scripts.items.map(i => i.path.split('/').pop() + ':' + i.transfer) },
    check: { dataTransfer: checkDataTransfer, budget: CHECK_BUDGET, cls: checkPhase.layoutShift,
      dataItems: checkPhase.data.items.map(i => i.path + ':' + i.transfer) },
    accessHandoverCls: handoverPhase.layoutShift,
    longLedgerCls: longRun.phase.layoutShift,
    shortLedgerCls: shortRun.phase.layoutShift,
    checksPassed: report.checks.filter(c => c.ok).length + '/' + report.checks.length,
    reportFile: 'var/review-report.json',
  };
  console.log(JSON.stringify(summary, null, 2));
  if (report.checks.some(c => !c.ok)) process.exitCode = 1;
} finally {
  await Promise.all([inspect.stop().catch(() => {}), access.stop().catch(() => {})]);
  await browser.close().catch(() => {});
  await host.close().catch(() => {});
}
