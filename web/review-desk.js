import { clock, events, kilos, products } from '../plant/rules.js';
import { button, card, flag, link, message, node, table, title } from './dom.js';
import { gates } from './gates.js';
import { load } from './request.js';

function quantities(run) {
  return card(node('h2', {}, '分装实数'),
    node('p', {}, '投入 ' + kilos(run.total) + '，包装 ' + kilos(run.net) + '，副产留存 ' + kilos(run.kept)
      + '，过程损耗 ' + kilos(run.loss) + '。'),
    table('原料投入', ['原料', '来源', '称量'], run.inputs.map(input => [
      input.id, input.township + ' ' + input.source, kilos(input.grams),
    ])));
}

function sourceStatus(run) {
  const rows = run.sourceChecks.map(check => [
    check.id, flag(check.state), check.at == null ? '—' : clock(check.at), check.issues.join('，'),
  ]);
  return card(node('h2', {}, '当前上游收检'),
    run.blockers.length ? message('这些收检状态影响当前放行决定。', true) : null,
    table('当前原料状态', ['编号', '状态', '最近收检', '异常'], rows));
}

function inspection(run) {
  if (!run.test) return null;
  return card(node('h2', {}, '成品复核凭证'),
    node('p', {}, clock(run.test.at) + ' · 抽检 ' + run.test.inspected + ' 份 · 样包净重 ' + run.test.sample + ' 克'),
    node('p', {}, run.test.note),
    run.test.issues.length ? message(run.test.issues.join('，'), true) : null);
}

function challengeBadge(challenge) {
  if (!challenge) return null;
  const label = challenge.status === 'closed'
    ? (challenge.decision === 'restored' ? '异议已办结·原依据仍标注' : '依据受质疑·已办结')
    : '依据受质疑·复查中';
  return node('span', { class: 'badge challenge', 'data-tone': 'challenge', title: '复查案 ' + challenge.caseId }, label);
}

function signingCard(run) {
  const rows = [];
  for (const signing of run.signings ?? []) {
    for (const cred of signing.credentials) {
      const entry = events[signing.kind] + ' · ' + clock(signing.at) + ' · #' + signing.seq
        + (signing.code ? ' · ' + signing.code : '');
      const credCell = node('span', { class: 'cred-cell' },
        link(cred.lotId + ' #' + cred.seq + (cred.at == null ? '' : ' · ' + clock(cred.at))
          + (cred.sealNo ? ' · 封签 ' + cred.sealNo : ''),
        '#record/' + cred.lotId + '/' + cred.seq, 'cred-link'),
        challengeBadge(cred.challenge));
      rows.push([entry, credCell, cred.challenge
        ? link('复查案', '#review/' + cred.challenge.caseId, 'action secondary tiny') : null]);
    }
  }
  const caseActions = (run.caseLinks ?? []).map(item =>
    link('复查案 ' + item.id.slice(0, 13) + '…', '#review/' + item.id, 'action secondary tiny'));
  return card(node('h2', {}, '原签发凭证入口'),
    node('p', { class: 'muted' }, '入口直达当时实际采用的那份收检记录；同一分钟的两次收检按序号区分，时间相邻但未采用的记录不在此列。'),
    rows.length
      ? table('签发与恢复实际采用的凭证', ['办理', '凭证（按序号精确到同一分钟）', '复查'], rows)
      : message('该批次尚未印码；放行生成查询码后，原签发凭证入口会固定在这里。'),
    caseActions.length ? node('div', { class: 'actions' }, ...caseActions) : null,
    node('div', { class: 'actions' }, link('凭证复查台账', '#reviews', 'action secondary')));
}

function detailed(run, signal) {
  const destination = node('div', { 'aria-live': 'polite' });
  const toggle = button('展开批次谱系', { class: 'secondary' });
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    destination.replaceChildren(message('正在读取原料和产品的历史证据…'));
    try {
      const { explore } = await import('./lineage-pane.js');
      if (signal.aborted) return;
      await explore(destination, run.id, signal);
      if (!signal.aborted) toggle.remove();
    } catch (error) {
      if (!signal.aborted) destination.replaceChildren(message(error.message, true));
      toggle.disabled = false;
    }
  });
  return card(node('h2', {}, '流向和原始凭证'),
    node('div', { class: 'actions' }, toggle, link('下载台账 CSV', '/v1/run/' + run.id + '/audit.csv', 'action secondary')),
    destination);
}

export async function show(context) {
  const run = await load('run/' + context.key, context.signal);
  const description = products[run.product].name + ' · ' + run.units + ' 包 · ' + clock(run.at) + ' 加工';
  const scan = run.tag ? card(
    node('h2', {}, '已印查询码'), link(run.tag, '/trace/' + run.tag),
    run.state === 'suspended' && run.stop
      ? message(run.stop.lot + ' 原料触发暂停。上游复检通过后还需确认恢复。', true) : null,
  ) : null;
  return [
    title(run.label, description, flag(run.state)),
    quantities(run), inspection(run), sourceStatus(run), scan, signingCard(run),
    ...gates(run, context), detailed(run, context.signal),
  ].filter(Boolean);
}
