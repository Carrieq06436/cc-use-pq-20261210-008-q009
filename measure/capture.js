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
  page.on('pageerror', error => errors.push(error.message));
  page.on('worker', worker => workerStarts.push(new URL(worker.url()).pathname));
  await page.coverage.startJSCoverage({ resetOnNavigation: false });

  async function observePhase(name, step, fullNavigation = false) {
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
    const snapshot = await page.evaluate(async marker => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        elapsed: Math.round(performance.now() - marker),
        resources: performance.getEntriesByType('resource').map(item => ({
          url: item.name, encoded: item.encodedBodySize, transfer: item.transferSize,
          duration: item.duration, initiator: item.initiatorType,
        })),
        shifts: window.tracePerformance.shift.filter(row => row.at >= marker),
        longTasks: window.tracePerformance.blocking.filter(row => row.at >= marker)
          .map(row => Math.round(row.duration)),
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    }, before);
    phases.push({
      name, elapsedMs: snapshot.elapsed, layoutShift: largestShift(snapshot.shifts), longTasks: snapshot.longTasks,
      overflow: snapshot.overflow, workers: workerStarts.slice(priorWorkers), ...classify(snapshot.resources),
    });
    return answer;
  }

  async function report() {
    const coverage = executed(await page.coverage.stopJSCoverage());
    const runtime = (await cdp.send('Performance.getMetrics')).metrics.filter(({ name }) =>
      ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'JSHeapUsedSize'].includes(name));
    return { phases, coverage, runtime, errors };
  }
  return { page, observePhase, report, phases, stop: () => context.close() };
}
