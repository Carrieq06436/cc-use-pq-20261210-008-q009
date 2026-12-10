import { clock, temperature } from '../plant/rules.js';
import { button, card, field, flag, link, message, node, submitForm, table, title } from './dom.js';
import { apply, load } from './request.js';

function credentialCard(view) {
  const c = view.credential;
  return card(node('h2', {}, '这份原始收检凭证'),
    table('凭证内容', ['项目', '记录'], [
      ['原料批次', c.lotId],
      ['现场时间', clock(c.at)],
      ['收货温度', temperature(c.measured)],
      ['运输封签', c.sealed ? '确认完好' : '封签异常'],
      ['封签号码', node('code', { 'data-seal-no': 'true' }, c.sealNo || '未登记')],
      ['收检凭证文字', c.note],
      ['异常', c.issues.length ? c.issues.join('，') : '无'],
    ]));
}

function twinsCard(view) {
  if (!view.twins.length) return null;
  const rows = view.twins.map(twin => [
    link('#' + twin.seq, '#record/' + twin.lotId + '/' + twin.seq),
    clock(twin.at), twin.sealNo || '—', twin.note,
  ]);
  return card(node('h2', {}, '同一分钟的其他收检（时间相邻）'),
    message('同一分钟可能收检两次。只有办理快照实际引用的序号才是签发依据；时间相邻但未被采用的记录，其异议不影响当前处置。'),
    table('同分钟凭证', ['序号', '分钟', '封签号码', '凭证'], rows));
}

function adoptionsCard(view) {
  const rows = view.adoptions.map(adoption => [
    '#' + adoption.seq,
    ({ packed: '加工分装', issued: '生成查询码', resumed: '复核恢复' })[adoption.type] ?? adoption.type,
    clock(adoption.at),
    link(adoption.label || adoption.runId, '#run/' + adoption.runId),
    adoption.state ? flag(adoption.state) : '—',
    adoption.code ? link(adoption.code, '/trace/' + adoption.code) : '—',
  ]);
  return card(node('h2', {}, '采用过这份凭证的办理'),
    rows.length
      ? table('凭证采用链', ['办理序号', '办理', '时间', '批次', '当前状态', '查询码'], rows)
      : message('没有任何分装、印码或恢复办理引用这份凭证：它只是时间相邻的记录。对它的异议不应影响当前处置。', true));
}

function casesCard(view) {
  if (!view.cases.length) return null;
  const rows = view.cases.map(item => [
    link(item.id, '#review/' + item.id),
    ({ filed: '已提交异议', checking: '复查中', closed: '复查已办结' })[item.status] ?? item.status,
    item.decision ?? '待办结',
    clock(item.at),
  ]);
  return card(node('h2', {}, '这份凭证上的复查案'),
    table('复查案件', ['案号', '状态', '结论', '提交分钟'], rows));
}

function objectionForm(lotId, seq, signal, refresh) {
  const reason = node('textarea', { name: 'reason', required: true, maxlength: '200', rows: '3',
    placeholder: '例如：现场核对封签号码有误，凭证记 SF-7301，实物封签为 SF-7310' });
  const correctSeal = node('input', { name: 'correctSeal', maxlength: '40', placeholder: '如 SF-7310' });
  const reporter = node('input', { name: 'reporter', required: true, maxlength: '40', value: '当班质检员' });
  const at = node('input', { type: 'number', name: 'at', required: true, min: '0', max: '1439', value: '830' });
  const save = button('提交凭证异议', { type: 'submit' });
  const result = node('div', { 'aria-live': 'polite' });
  const form = node('form', { class: 'stack' },
    field('异议理由（按原始凭证的确切内容）', reason),
    node('div', { class: 'grid' }, field('封签号码应为（可选）', correctSeal),
      field('提交人', reporter), field('登记现场分钟', at)),
    save, result);
  submitForm(form, save, async values => {
    try {
      const answer = await apply('object', {
        credential: { lotId, seq: Number(seq) },
        reason: values.get('reason'),
        correctSeal: values.get('correctSeal') || null,
        reporter: values.get('reporter'),
        at: Number(values.get('at')),
      });
      if (signal.aborted) return;
      result.replaceChildren(message('异议已提交，复查案号 ' + answer.entity + '。经办人将从这份确切凭证发起复查。'),
        node('div', { class: 'actions' },
          link('打开复查案', '#review/' + answer.entity, 'action'),
          link('下载单份复查凭据', '/v1/case/' + answer.entity + '/credential', 'action secondary')));
      await refresh();
    } catch (error) {
      if (!signal.aborted) result.replaceChildren(message(error.message, true));
    }
  });
  return card(node('h2', {}, '按这份原始凭证提交异议'),
    node('p', { class: 'muted' }, '提交会固定凭证序号与采用链；若当前处置仍引用该凭证，经办人发起复查后将先限制流通。'),
    form);
}

function longLedger(lotId) {
  const host = node('div', { 'aria-live': 'polite' });
  const toggle = button('展开该原料完整收检账本', { class: 'secondary' });
  const items = [];
  let cursor = null;
  function draw(total) {
    const rows = items.map(item => [
      link('#' + item.seq, '#record/' + lotId + '/' + item.seq),
      clock(item.at), item.sealNo || '—', item.note,
      item.issues.length ? item.issues.join('，') : '合格',
    ]);
    host.replaceChildren(table('原料 ' + lotId + ' 收检账本（共 ' + total + ' 条，已载 ' + items.length + '）',
      ['序号', '分钟', '封签号码', '凭证', '异常'], rows));
  }
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    try {
      const query = new URLSearchParams({ limit: '20' });
      if (cursor) query.set('before', String(cursor));
      const page = await load('lot/' + lotId + '/credentials?' + query.toString());
      items.push(...page.items);
      cursor = page.nextBefore;
      draw(page.total);
      toggle.disabled = !cursor;
      toggle.textContent = cursor ? '加载更早的收检记录' : '已到账本最早记录';
    } catch (error) {
      toggle.disabled = false;
      host.replaceChildren(message(error.message, true));
    }
  });
  return card(node('h2', {}, '长历史账本对照'),
    node('p', { class: 'muted' }, '与批次办理账本使用同一张台账表和同一套序号；超过两百条时按游标分页，地址中的序号可直达当时那份记录。'),
    node('div', { class: 'actions' }, toggle), host);
}

export async function show({ key, signal, refresh }) {
  const [lotId, seqText] = key.split('/');
  const seq = Number(seqText);
  const view = await load('credential/' + lotId + '/' + seq, signal);
  const c = view.credential;
  return [
    title('原始收检凭证 ' + lotId + ' #' + seq,
      '现场分钟 ' + clock(c.at) + ' · ' + c.note.slice(0, 40),
      view.cases.length ? node('span', { class: 'badge challenge', 'data-tone': 'challenge' }, '已有复查案') : null),
    credentialCard(view),
    twinsCard(view),
    adoptionsCard(view),
    casesCard(view),
    objectionForm(lotId, seq, signal, refresh),
    longLedger(lotId),
  ].filter(Boolean);
}
