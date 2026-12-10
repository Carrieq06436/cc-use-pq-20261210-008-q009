import { clock, decisionNames, disputeNames, products, stageNames, temperature } from '../plant/rules.js';
import { button, card, field, flag, link, message, node, plain, number, submitForm, table, title } from './dom.js';
import { apply, load } from './request.js';

function statusPill(record) {
  return node('span', { class: 'badge', 'data-state': record.status === 'open' ? 'suspended' : 'accepted' },
    disputeNames[record.status]);
}

function disputesCard(view, context) {
  if (!view.disputes.length) {
    return card(node('h2', {}, '异议与复查'), node('p', { class: 'muted' }, '该凭证尚未收到异议。'));
  }
  const rows = table('异议复查记录', ['状态', '提出分钟', '异议说明', '复查分钟', '替代凭证', '复查结论'],
    view.disputes.map(record => [
      statusPill(record), clock(record.at), record.note,
      record.clearedAt == null ? '—' : clock(record.clearedAt),
      record.replacement ? link(record.replacement, '/receipt/' + record.replacement) : '—',
      record.resolveNote ?? '—',
    ]));
  return card(node('h2', {}, '异议与复查'), rows);
}

function adoptionsCard(view) {
  if (!view.adoptions.length) {
    return card(node('h2', {}, '采用记录'),
      node('p', { class: 'muted' }, '没有任何印码或恢复采用过这份凭证；对它的异议不会影响当前处置。'));
  }
  const rows = table('采用该凭证的办理', ['批次', '办理', '分钟', '本批用量', '依据性质', '批次状态'],
    view.adoptions.map(item => [
      link(item.label, '#run/' + item.run),
      decisionNames[item.decision] ?? item.decision,
      clock(item.decisionAt), (item.grams / 1000).toLocaleString('zh-CN') + ' kg',
      item.current
        ? (item.challenged
            ? node('span', { class: 'badge', 'data-state': 'suspended' }, '当前依据 · 复查中')
            : node('span', { class: 'badge', 'data-state': 'accepted' }, '当前依据'))
        : node('span', { class: 'badge', 'data-state': 'failed' }, '历史依据'),
      flag(item.state),
    ]));
  const challenged = view.disputes.length > 0;
  return card(node('h2', {}, '采用记录'),
    challenged && message('该凭证曾被提出异议，历史办理永久保留"依据受质疑"标记。', true), rows);
}

function actionCard(view, context) {
  const open = view.disputes.some(record => record.status === 'open');
  const at = number('at', view.receipt.at, 1439, Math.min(1439, view.receipt.at + 1));
  const note = plain('note', 160);
  const result = node('div', { 'aria-live': 'polite' });
  if (!open) {
    const control = button('提交凭证异议', { type: 'submit' });
    const form = node('form', {}, node('p', { class: 'muted' },
        '从这份确切证据发起复查；仅实际采用它的印码或恢复会被重新核验。'),
      node('div', { class: 'grid' }, field('现场分钟', at), field('异议说明（如封签号码有误）', note)),
      control, result);
    submitForm(form, control, async values => {
      try {
        await apply('dispute', {
          receipt: view.receipt.receipt, at: Number(values.get('at')), note: values.get('note'),
        });
        if (!context.signal.aborted) await context.refresh();
      } catch (error) {
        if (!context.signal.aborted) result.replaceChildren(message(error.message, true));
      }
    });
    return card(node('h2', {}, '发起复查'), form);
  }
  const replacement = plain('replacement', 20);
  const control = button('办妥复查', { type: 'submit' });
  const form = node('form', {}, node('p', { class: 'muted' },
      '确认另一份有效证据后填写替代凭证编号；仍引用本凭证的批次须随后人工办理恢复。'),
    node('div', { class: 'grid' }, field('现场分钟', at),
      field('替代凭证编号（可留空表示仅登记结论）', replacement)),
    field('复查结论', note), control, result);
  submitForm(form, control, async values => {
    try {
      const replacementValue = String(values.get('replacement') ?? '').trim();
      await apply('recheck', {
        receipt: view.receipt.receipt, at: Number(values.get('at')), note: values.get('note'),
        ...(replacementValue ? { replacement: replacementValue } : {}),
      });
      if (!context.signal.aborted) await context.refresh();
    } catch (error) {
      if (!context.signal.aborted) result.replaceChildren(message(error.message, true));
    }
  });
  return card(node('h2', {}, '复查办理'), message('该凭证正在复查中，引用它的当前处置已限制流通。', true), form);
}

export async function show({ key, signal, refresh }) {
  const view = await load('receipt/' + key, signal);
  const { receipt } = view;
  const head = title(receipt.receipt,
    products[receipt.product].kind + ' · ' + receipt.township + ' ' + receipt.source
      + ' · 该原料第 ' + view.ledgerSize + ' 份收检凭证',
    view.disputes.some(record => record.status === 'open')
      ? node('span', { class: 'badge', 'data-state': 'suspended' }, '复查中')
      : view.disputes.length
        ? node('span', { class: 'badge', 'data-state': 'accepted' }, '已办妥复查')
        : null);
  const original = card(node('h2', {}, '原始收检记录'),
    node('p', {}, clock(receipt.at) + ' · ' + temperature(receipt.measured)
      + ' · 运输封签 ' + (receipt.sealed ? '完好' : '异常')),
    node('p', {}, receipt.note),
    receipt.issues.length ? message(receipt.issues.join('，'), true)
      : node('p', { class: 'muted' }, '符合演练收货规则'),
    node('p', { class: 'muted' }, '当前该原料的最新凭证：',
      view.currentReceipt ? link(view.currentReceipt, '/receipt/' + view.currentReceipt) : node('span', {}, '—'),
      ' · 原料当前状态 ', flag(view.lotState),
      node('span', { class: 'muted' }, '（' + stageNames[view.lotState] + '）')));
  return [head, original, disputesCard(view, { signal, refresh }), adoptionsCard(view),
    actionCard(view, { signal, refresh })];
}
