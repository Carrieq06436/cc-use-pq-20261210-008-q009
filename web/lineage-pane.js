import { clock, events, kilos, stageNames } from '../plant/rules.js';
import { field, flag, link, menu, node, table } from './dom.js';
import { load } from './request.js';

function workerLayout(graph, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/assets/lineage-worker.js', { type: 'module', name: 'lineage-layout' });
    function settle(callback, payload) {
      signal.removeEventListener('abort', abort);
      worker.terminate();
      callback(payload);
    }
    const abort = () => settle(reject, new DOMException('工作区已经切换', 'AbortError'));
    worker.addEventListener('error', event => settle(reject, new Error(event.message || '谱系计算不可用')), { once: true });
    worker.addEventListener('message', event => {
      if (event.data.error) settle(reject, new Error(event.data.error));
      else settle(resolve, event.data.result);
    }, { once: true });
    if (signal.aborted) abort();
    else {
      signal.addEventListener('abort', abort, { once: true });
      worker.postMessage(graph);
    }
  });
}

function receiptMarker(item) {
  if (!item.receipt) return null;
  const badge = item.open
    ? node('span', { class: 'badge', 'data-state': 'suspended' }, '复查中')
    : item.disputed
      ? node('span', { class: 'badge', 'data-state': 'failed' }, '曾受质疑')
      : null;
  return node('div', {}, link(item.receipt, '/receipt/' + item.receipt), badge);
}

function chronicle(caption, items) {
  return table(caption, ['序号', '事件', '分钟', '凭证', '凭证编号', '异常'], items.map(item => [
    item.seq.toString(), events[item.type], clock(item.at), item.note, receiptMarker(item),
    item.issues.join('，'),
  ]));
}

function quantityScale(outputs) {
  const aggregate = outputs.map(row => row.kind + ' ' + kilos(row.grams) + '（' + row.share.toFixed(1) + '%）');
  return node('div', {},
    node('h3', {}, '产出去向'),
    node('div', { class: 'meter', 'aria-hidden': true }, outputs.map(row =>
      node('span', { style: 'width:' + row.share + '%' }))),
    node('ul', {}, aggregate.map(item => node('li', {}, item))));
}

function sourcesTable(sources) {
  const chooser = menu('source-detail', sources.map(row => [row.id, row.id + ' ' + row.name]));
  const rows = table('谱系投入', ['批号', '来源', '本批使用', '当前余量', '当前状态'], sources.map(row => [
    row.id, row.name, kilos(row.grams), kilos(row.balance), flag(row.state),
  ]));
  const timeline = node('div', { 'aria-live': 'polite' });
  function change() {
    const current = sources.find(row => row.id === chooser.value);
    timeline.replaceChildren(chronicle('原料 ' + current.id + ' · ' + stageNames[current.state], current.entries));
  }
  chooser.addEventListener('change', change);
  change();
  return [rows, field('选择原料证据', chooser), timeline];
}

export async function explore(place, id, signal) {
  const graph = await load('run/' + id + '/graph', signal);
  const model = await workerLayout(graph, signal);
  if (signal.aborted) return;
  place.replaceChildren(
    node('h3', {}, '批次谱系'),
    quantityScale(model.outputs),
    ...sourcesTable(model.sources),
    node('p', {}, model.issueCount + ' 次上游收检触发本批暂停'),
    chronicle('分装与流通办理', model.batchHistory));
}
