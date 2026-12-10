import { clock, kilos, products, temperature } from '../plant/rules.js';
import { button, card, field, flag, link, menu, message, node, number, plain, submitForm, table, title } from './dom.js';
import { apply, load } from './request.js';

const receiptPattern = /^L-\d{3}-R-\d{3}$/;

function evidence(lot) {
  if (!lot.review) return node('p', {}, '待录入第一份收检凭证。');
  const receiptLine = node('p', {}, '当前记录 ', link(lot.review.receipt, '/receipt/' + lot.review.receipt),
    ' · ' + clock(lot.review.at) + ' · ' + temperature(lot.review.measured)
    + ' · ' + (lot.review.issues.join('，') || '符合演练收货规则'),
    lot.review.open ? node('span', { class: 'badge', 'data-state': 'suspended' }, '复查中')
      : lot.review.disputed ? node('span', { class: 'badge', 'data-state': 'failed' }, '曾受质疑') : null);
  const details = node('div', {}, receiptLine,
    node('p', { class: 'muted' }, '该原料累计 ' + lot.ledger + ' 份收检凭证，同一分钟可分别登记。'));
  if (!lot.allocations.length) return details;
  const related = lot.allocations.map(row => node('li', {},
    link(row.label, '#run/' + row.id), ' · ' + kilos(row.grams) + ' ', flag(row.status)));
  return node('div', {}, details, node('p', {}, '此批原料已投入的加工记录'), node('ul', {}, related));
}

function lookupCard() {
  const control = plain('receipt', 20);
  const save = button('打开复查凭据', { type: 'submit' });
  const notes = node('div', { 'aria-live': 'polite' });
  const form = node('form', {}, node('p', { class: 'muted' },
      '督查交班只给出凭证地址时，输入编号即可在完整历史里打开那份原始记录。'),
    field('收检凭证编号（如 L-101-R-007）', control), save, notes);
  submitForm(form, save, async values => {
    const receipt = String(values.get('receipt') ?? '').trim().toUpperCase();
    if (!receiptPattern.test(receipt)) {
      notes.replaceChildren(message('凭证编号格式应为 L-三位批号-R-三位序号。', true));
      return;
    }
    location.assign('/receipt/' + receipt);
  });
  return card(node('h2', {}, '按凭证地址复查'), form);
}

export async function show({ signal, refresh }) {
  const { lots } = await load('inventory', signal);
  const picture = table('原料与可用余量', ['批次', '产品原料', '产地', '到货', '结余', '状态'], lots.map(lot => [
    lot.id, products[lot.product].kind, lot.township, kilos(lot.grams), kilos(lot.remaining), flag(lot.state),
  ]));
  const chosen = menu('lot', lots.map(lot => [lot.id, lot.id + ' · ' + lot.source]));
  const minute = number('at', 0, 1439, 500);
  const metric = number('measured', -100, 500, 60);
  const seal = menu('sealed', [['yes', '完好'], ['no', '异常']]);
  const note = plain('note', 120);
  const control = button('保存收检', { type: 'submit' });
  const notes = node('div', { 'aria-live': 'polite' });
  const status = node('div');
  const index = new Map(lots.map(lot => [lot.id, lot]));
  const form = node('form', {}, node('div', { class: 'grid' },
    field('原料批次', chosen), field('现场分钟', minute), field('温度（十分之一摄氏度）', metric),
    field('封签', seal), field('收检凭证', note)), status, control, notes);
  function selection() {
    const lot = index.get(chosen.value);
    if (!lot) return;
    status.replaceChildren(evidence(lot));
    minute.value = Math.max(lot.review?.at ?? lot.at, 500);
    notes.replaceChildren();
  }
  chosen.addEventListener('change', selection);
  selection();
  submitForm(form, control, async values => {
    const lot = index.get(values.get('lot'));
    try {
      await apply('review', {
        id: lot.id, revision: lot.revision, at: Number(values.get('at')), measured: Number(values.get('measured')),
        sealed: values.get('sealed') === 'yes', note: values.get('note'),
      });
      if (!signal.aborted) await refresh();
    } catch (error) {
      if (!signal.aborted) notes.replaceChildren(message(error.message, true));
    }
  });
  return [title('原料收检', '收检结果会同步影响下游已放行批次。'),
    card(picture), lookupCard(), card(node('h2', {}, '登记收检'), form)];
}
