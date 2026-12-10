import { chromium } from 'playwright-core';
import { classify, executed, largestShift } from './aggregate.js';

export function launch() {
  return chromium.launch({
    headless: true, executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
}

function observe() {
  performance.setResourceTimingBufferSize(1200);
  window.tracePerformance = { shift: [], blocking: [] };
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.tracePerformance.shift.push({ at: entry.startTime, score: entry.value, input: entry.hadRecentInput });
    }
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.tracePerformance.blocking.push({ at: entry.startTime, duration: entry.duration });
    }
  }).observe({ type: 'longtask', buffered: true });
}

async function snapshot(page, marker) {
  return page.evaluate(async point => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      elapsed: Math.round(performance.now() - point),
      resources: performance.getEntriesByType('resource').map(item => ({
        url: item.name, encoded: item.encodedBodySize, transfer: item.transferSize,
        duration: item.duration, initiator: item.initiatorType,
      })),
      shifts: window.tracePerformance.shift.filter(row => row.at >= point),
      longTasks: window.tracePerformance.blocking.filter(row => row.at >= point)
        .map(row => Math.round(row.duration)),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  }, marker);
}

export async function session(browser, narrow) {
  const context = await browser.newContext({
    viewport: narrow ? { width: 390, height: 844 } : { width: 1320, height: 860 },
    deviceScaleFactor: 1, isMobile: narrow, hasTouch: narrow, acceptDownloads: true,
  });
  await context.addInitScript(observe);
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCache');
  await cdp.send('Performance.enable');
  if (narrow) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 64, downloadThroughput: 520000, uploadThroughput: 210000,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 3 });
  }
  const errors = [];
  const workerStarts = [];
  const phases = [];
  const network = new Map();
  let sequence = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('worker', worker => workerStarts.push(new URL(worker.url()).pathname));
  cdp.on('Network.requestWillBeSent', event => {
    network.set(event.requestId, {
      url: event.request.url,
      path: new URL(event.request.url).pathname,
      status: 0,
      transfer: 0,
      finished: false,
      startedAt: ++sequence,
    });
  });
  cdp.on('Network.loadingFinished', event => {
    const entry = network.get(event.requestId);
    if (!entry) return;
    entry.transfer = event.encodedDataLength;
    entry.finished = true;
  });
  cdp.on('Network.responseReceived', event => {
    const entry = network.get(event.requestId);
    if (entry) entry.status = event.response.status;
  });
  await page.coverage.startJSCoverage({ resetOnNavigation: false });

  function networkSince(marker) {
    return [...network.values()].filter(item => item.finished && item.startedAt > marker);
  }

  async function observePhase(name, step, fullNavigation = false) {
    const marker = fullNavigation ? 0 : sequence;
    const before = fullNavigation ? 0 : await page.evaluate(() => {
      performance.clearResourceTimings();
      return performance.now();
    });
    const priorWorkers = workerStarts.length;
    let answer;
    try {
      answer = await step();
    } catch (error) {
      const visible = await page.locator('main').innerText().catch(() => '');
      throw new Error(name + ' @ ' + page.url() + '\n' + visible + '\n' + errors.join('\n'), { cause: error });
    }
    const shot = await snapshot(page, before);
    phases.push({
      name, elapsedMs: shot.elapsed, layoutShift: largestShift(shot.shifts), longTasks: shot.longTasks,
      overflow: shot.overflow, workers: workerStarts.slice(priorWorkers),
      apiRequests: networkSince(marker), ...classify(shot.resources),
    });
    return answer;
  }

  // 全新上下文冷开：不与工位会话共享内存或磁盘缓存
  async function measureCold(name, target, ready) {
    const cold = await browser.newContext({
      viewport: { width: 1320, height: 860 },
      deviceScaleFactor: 1, isMobile: false, hasTouch: false, acceptDownloads: true,
    });
    try {
      await cold.addInitScript(observe);
      const coldPage = await cold.newPage();
      coldPage.setDefaultTimeout(6500);
      await coldPage.goto(target);
      await ready(coldPage);
      const shot = await snapshot(coldPage, 0);
      const phase = {
        name, elapsedMs: shot.elapsed, layoutShift: largestShift(shot.shifts), longTasks: shot.longTasks,
        overflow: shot.overflow, workers: [], ...classify(shot.resources),
      };
      phases.push(phase);
      return phase;
    } finally {
      await cold.close();
    }
  }

  async function report() {
    const coverage = executed(await page.coverage.stopJSCoverage());
    const runtime = (await cdp.send('Performance.getMetrics')).metrics.filter(({ name }) =>
      ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'JSHeapUsedSize'].includes(name));
    return { phases, coverage, runtime, errors };
  }
  return { page, observePhase, measureCold, report, stop: () => context.close() };
}
