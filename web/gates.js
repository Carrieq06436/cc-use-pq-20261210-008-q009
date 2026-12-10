import { products } from '../plant/rules.js';
import { button, card, field, menu, message, node, number, plain, submitForm } from './dom.js';
import { apply } from './request.js';

function operationForm(run, context, config) {
  const { action, heading, detail, fields, payload } = config;
  const at = number('at', run.lastAt, 1439, run.lastAt + (run.lastAt < 1439 ? 1 : 0));
  const note = plain('note', 120);
  const save = button(heading, { type: 'submit' });
  const result = node('div', { 'aria-live': 'polite' });
  const form = node('form', {},
    node('div', { class: 'grid' }, field('现场分钟', at), field('办理凭证', note), fields), save, result);
  submitForm(form, save, async values => {
    try {
      await apply(action, {
        id: run.id, revision: run.revision, at: Number(values.get('at')), note: values.get('note'),
        ...(payload ? payload(values) : {}),
      });
      if (!context.signal.aborted) await context.refresh();
    } catch (error) {
      if (context.signal.aborted) return;
      const refresh = button('读取当前办理状态', { class: 'secondary' });
      refresh.addEventListener('click', context.refresh);
      result.replaceChildren(message(error.message, true), refresh);
    }
  });
  return node('details', { open: action !== 'withdraw', class: 'stack' },
    node('summary', {}, heading + '表单'), node('p', { class: 'muted' }, detail), form);
}

function sample(run, context) {
  const weigh = number('sample', 1, 1000, products[run.product].packGrams);
  const sampleCount = number('inspected', 1, run.units, Math.min(2, run.units));
  const condition = menu('safe', [['yes', '完好'], ['no', '异常']]);
  return operationForm(run, context, {
    action: 'test', heading: '登记成品复核', detail: '登记抽样的单包净重与包装状态。',
    fields: [field('单包净重（克）', weigh), field('抽样份数', sampleCount), field('包装状态', condition)],
    payload: values => ({
      sample: Number(values.get('sample')), inspected: Number(values.get('inspected')), packGood: values.get('safe') === 'yes',
    }),
  });
}

export function gates(run, context) {
  const actions = [];
  if (['prepared', 'failed', 'checked'].includes(run.state)) actions.push(sample(run, context));
  if (run.state === 'checked') actions.push(operationForm(run, context, {
    action: 'issue', heading: '放行并生成查询码', detail: '核对所有原料的当前收检状态，并固定本次印码记录。',
  }));
  if (run.state === 'suspended') actions.push(operationForm(run, context, {
    action: 'restart', heading: '确认恢复流通', detail: '前往原料收检确认异常已处理，复核后保留原码及签发记录。',
  }));
  if (['live', 'suspended'].includes(run.state)) actions.push(operationForm(run, context, {
    action: 'withdraw', heading: '撤回放行', detail: '撤回后原码继续显示撤回状态，不能恢复。',
  }));
  return actions.map(item => card(item));
}
