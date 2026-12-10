import { clock, kilos, products, simulatedDay } from '../plant/rules.js';
import { button, card, flag, message, node, table, title } from './dom.js';
import { load } from './request.js';

export async function show({ key, signal, refresh }) {
  const view = await load('trace/' + key, signal);
  const { facts } = view;
  const reload = button('刷新当前处置', { class: 'secondary' });
  reload.addEventListener('click', refresh);
  const rows = facts.origins.map(item => [
    item.id, item.township, item.source, kilos(item.grams), clock(item.receivedCheckAt),
  ]);
  const challengeNote = view.printBasis?.challenged
    ? card(node('p', { class: 'message challenge-note', role: 'status' },
        '原签发依据曾被提出凭证异议，原印码记录已标明依据受到质疑；本码当前按有效恢复处置。'))
    : null;
  return [
    title(products[facts.product].name, '公开查询码 ' + key, flag(view.status)),
    card(message(view.message, view.status !== 'live'),
      node('p', {}, '放行记录 ' + simulatedDay + ' ' + clock(facts.issuedAt)),
      node('p', {}, '最近处置 ' + clock(view.lastDecision)), reload,
      node('p', {}, '原签发摘要 ', node('code', { 'data-seal': 'true' }, view.digest))),
    challengeNote,
    card(node('h2', {}, '印码时的生产记录'),
      node('p', {}, '分装 ' + facts.units + ' 份 · 净重合计 ' + kilos(facts.weight)),
      node('p', {}, '加工 ' + clock(facts.packedAt) + ' · 成品复核 ' + clock(facts.testedAt)),
      table('原料去向', ['批次', '产地', '合作组', '本批用量', '签发时收检'], rows)),
  ];
}
