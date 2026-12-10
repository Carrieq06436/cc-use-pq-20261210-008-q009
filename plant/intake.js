import { current, demand, find, integer, text, time } from './errors.js';
import { products } from './rules.js';
import { receiptDisputeState } from './dispute.js';

const loads = [
  ['L-101', 'pear', '北坡一组', '青桥', 13200, 420],
  ['L-102', 'pear', '河岔二组', '青桥', 9600, 433],
  ['L-103', 'pear', '白石三组', '兰亭', 18200, 445],
  ['L-104', 'pear', '同顺二组', '兰亭', 14000, 510],
  ['L-201', 'plum', '缸桥一组', '柳溪', 7800, 455],
  ['L-202', 'plum', '竹岭二组', '柳溪', 16100, 480],
  ['L-203', 'plum', '玉田二组', '南岗', 20100, 500],
];

export function initialIntake() {
  return loads.map(([id, product, source, township, grams, at]) => ({
    type: 'intake',
    body: { id, product, source, township, grams, at },
  }));
}

export function reviewLot(state, input) {
  const lot = find(state.lots, input.id);
  current(lot, input.revision);
  const at = time(input.at);
  demand(at >= (lot.review?.at ?? lot.at), 'chronology', '收检时间不能早于该批次最新现场记录');
  const measured = integer(input.measured, '温度（十分之一摄氏度）', -100, 500);
  demand(typeof input.sealed === 'boolean', 'seal', '确认运输封签是否完整');
  const note = text(input.note, '原始收检凭证');
  const criteria = products[lot.product];
  const issues = [];
  if (!input.sealed) issues.push('运输封签异常');
  if (measured > criteria.coldMax) issues.push('高于该类原料的模拟收货上限');
  const impacted = issues.length ? [...state.runs.values()]
    .filter(run => ['live', 'suspended'].includes(run.state) && run.inputs.some(item => item.id === lot.id))
    .map(run => run.id) : [];
  demand(impacted.every(id => at >= state.runs.get(id).lastAt), 'chronology',
    '补检登记时间不能早于既有成品放行记录');
  const receipt = lot.id + '-R-' + String((lot.ledger?.length ?? 0) + 1).padStart(3, '0');
  return {
    type: 'reviewed',
    body: { id: lot.id, receipt, at, measured, sealed: input.sealed, note, issues, impacted },
  };
}

export function acceptedInputs(state, inputs, at) {
  return inputs.map(({ id }) => {
    const lot = find(state.lots, id);
    demand(lot.state === 'accepted', 'source_hold', '上游原料仍需收检或已暂停使用', 409, { lot: lot.id });
    demand(!receiptDisputeState(state, lot.review.receipt).open, 'evidence_dispute',
      '该原料当前收检凭证正在复查，暂不能作为办理依据', 409, { lot: lot.id, receipt: lot.review.receipt });
    demand(at >= lot.review.at, 'chronology', '加工或放行不得早于该批次最新收检');
    return { id, review: lot.review };
  });
}
