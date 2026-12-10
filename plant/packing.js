import { randomUUID } from 'node:crypto';
import { current, demand, find, integer, text, time } from './errors.js';
import { acceptedInputs } from './intake.js';
import { products } from './rules.js';

function weigh(state, entries, product) {
  demand(Array.isArray(entries) && entries.length >= 1 && entries.length <= 12, 'inputs', '选择 1 至 12 个原料批次');
  const used = new Set();
  return entries.map(entry => {
    demand(entry && typeof entry === 'object', 'inputs', '原料行格式错误');
    const lot = find(state.lots, entry.id);
    demand(!used.has(lot.id), 'duplicates', '同一原料只能填写一次');
    used.add(lot.id);
    current(lot, entry.revision);
    demand(lot.product === product, 'product_mismatch', '原料与加工产品不匹配');
    const grams = integer(entry.grams, '用量（克）', 1, 100000);
    demand(grams <= lot.remaining, 'stock', '原料余量不足', 409, { lot: lot.id, remaining: lot.remaining });
    return { id: lot.id, grams, source: lot.source, township: lot.township };
  });
}

export function makeRun(state, input) {
  const product = input.product;
  demand(Object.hasOwn(products, product), 'product', '请选择加工产品');
  const rule = products[product];
  const inputs = weigh(state, input.inputs, product);
  const at = time(input.at);
  const checks = acceptedInputs(state, inputs, at);
  const label = text(input.label, '分装批次名称', 48);
  const units = integer(input.units, '份数', 1, 4000);
  const kept = integer(input.kept, '副产留存量（克）', 0, 500000);
  const loss = integer(input.loss, '过程损耗量（克）', 0, 100000);
  const total = inputs.reduce((sum, row) => sum + row.grams, 0);
  const net = units * rule.packGrams;
  demand(net + kept + loss === total, 'mass_balance', '投入应等于包装净重、副产留存和过程损耗之和',
    422, { total, net, kept, loss, deviation: total - net - kept - loss });
  demand(loss * 1000 <= total * rule.lossPermille, 'yield_limit', '过程损耗超出演练工艺允许的比例', 422);
  return {
    type: 'packed',
    body: { id: 'P-' + randomUUID(), product, inputs, checks, at, label, units, net, kept, loss, total },
  };
}

export function testRun(state, input) {
  const run = find(state.runs, input.id);
  current(run, input.revision);
  demand(['prepared', 'failed', 'checked'].includes(run.state),
    'already_issued', '已印码批次须使用流通处置入口', 409);
  const at = time(input.at);
  demand(at >= run.lastAt, 'chronology', '复核时间不得早于分装或前次复核');
  const sample = integer(input.sample, '抽样单包净重', 1, 1000);
  const inspected = integer(input.inspected, '抽样份数', 1, run.units);
  const note = text(input.note, '台秤与封装凭证');
  demand(typeof input.packGood === 'boolean', 'sample_pack', '请核验包装完整性');
  const { packGrams, tolerance } = products[run.product];
  const issues = [];
  if (!input.packGood) issues.push('样包封装异常');
  if (Math.abs(sample - packGrams) > tolerance) issues.push('样包净重超出允许偏差');
  return { type: 'tested', body: { id: run.id, at, sample, inspected, packGood: input.packGood, note, issues } };
}
