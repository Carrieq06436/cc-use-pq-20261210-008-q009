import { products, simulatedDay } from '../plant/rules.js';
import { card, flag, link, message, table, title } from './dom.js';
import { load } from './request.js';

export async function show({ signal }) {
  const { runs } = await load('floor', signal);
  return [
    title('加工批次', simulatedDay + ' · 工位记录', link('记录加工', '#pack', 'action')),
    runs.length ? card(table('批次进度', ['批次', '商品', '份数', '状态', '查询码'], runs.map(row => [
      link(row.label, '#run/' + row.id), products[row.product].name, row.units.toString(), flag(row.state),
      row.tag ? link(row.tag, '/trace/' + row.tag) : null,
    ]))) : message('当天尚无加工记录，请先在原料工位核对收检。'),
  ];
}
