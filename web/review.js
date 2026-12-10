import { clock, caseStatusNames } from '../plant/rules.js';
import { button, card, field, flag, link, menu, message, node, number, plain, submitForm, table, title } from './dom.js';
import { apply, load } from './request.js';

const DECISION_LABELS = [
  ['no_effect', '凭证未被采用，不影响当前处置'],
  ['basis_flagged', '原印码依据受质疑，当前按有效恢复办理'],
  ['restored', '确认另一份有效证据并办结，准予恢复'],
  ['upheld', '异议成立，维持限制处置'],
  ['rejected', '异议不成立，解除本次限制'],
];

function caseBadge(status) {
  return node('span', { class: 'badge case-badge', 'data-tone': status }, caseStatusNames[status] ?? status);
}

function shortId(id) {
  return id.slice(0, 18) + '…';
}

function errorBox() {
  return node('div', { 'aria-live': 'polite' });
}

function bindSubmit(form, save, work, result, refresh, signal) {
  submitForm(form, save, async values => {
    try {
      await work(values);
      if (!signal.aborted) await refresh();
    } catch (error) {
      if (!signal.aborted) result.replaceChildren(message(error.message, true));
    }
  });
}

function caseList(signal) {
  return load('cases', signal).then(({ cases }) => {
    const rows = cases.map(item => [
      link(shortId(item.id), '#review/' + item.id),
      caseBadge(item.status),
      link(item.credential.lotId + ' #' + item.credential.seq,
        '#record/' + item.credential.lotId + '/' + item.credential.seq),
      item.reason,
      item.adoptions.length
        ? node('span', { class: 'run-links' }, ...item.adoptions.map(a =>
            node('span', { class: 'inline-run' }, link(a.label || a.runId.slice(0, 12), '#run/' + a.runId))))
        : '未被采用',
      clock(item.at),
    ]);
    return [
      title('凭证复查台账', '按确切凭证受理异议，记录发起复查、范围判定与办结结论。',
        link('打开加工批次', '#floor', 'action secondary')),
      card(cases.length
        ? table('复查案件', ['案号', '状态', '指定凭证', '异议理由', '涉及办理', '提交分钟'], rows)
        : message('暂无复查案件。质检员可在内部批次页的“原签发凭证入口”打开具体收检凭证并提交异议。')),
    ];
  });
}

function objectionCard(dossier) {
  const c = dossier.credential;
  return card(node('h2', {}, '异议依据：确切凭证'),
    table('异议内容', ['项目', '记录'], [
      ['复查案号', dossier.id],
      ['提交时间', clock(dossier.at)],
      ['提交人', dossier.reporter || '当班质检员'],
      ['指定凭证', link(c.lotId + ' #' + c.seq + '（' + clock(c.at) + '）', '#record/' + c.lotId + '/' + c.seq)],
      ['凭证封签号码', node('code', { 'data-seal-no': 'true' }, c.sealNo || '未登记')],
      ['异议理由', dossier.reason],
      ['更正封签号', dossier.correctSeal || '—'],
    ]),
    node('div', { class: 'actions' },
      link('在项目中打开原记录', '#record/' + c.lotId + '/' + c.seq, 'action'),
      link('下载单份复查凭据', '/v1/case/' + dossier.id + '/credential', 'action secondary')));
}

function adoptionCard(dossier) {
  const adoptions = dossier.credentialDetail?.adoptions?.length
    ? dossier.credentialDetail.adoptions : dossier.adoptions;
  const rows = adoptions.map(adoption => [
    '#' + adoption.seq,
    ({ packed: '加工分装', issued: '原印码签发', resumed: '恢复办理' })[adoption.type] ?? adoption.type,
    clock(adoption.at),
    link(adoption.label || adoption.runId, '#run/' + adoption.runId),
    adoption.state ? flag(adoption.state) : '—',
  ]);
  return card(node('h2', {}, '采用过该凭证的办理（沿证据链定位）'),
    rows.length ? table('凭证采用链', ['办理序号', '环节', '时间', '批次', '当前状态'], rows)
      : message('完整历史中没有办理快照引用这份凭证；它只是时间相邻的记录。', true));
}

function startForm(dossier, context) {
  const result = errorBox();
  const handler = plain('handler', 40);
  handler.value = '复查经办人';
  const at = number('at', 0, 1439, Math.min(1439, (dossier.at ?? 800) + 10));
  const note = plain('note', 200);
  const scope = node('select', { name: 'scope' });
  scope.append(node('option', { value: 'all' }, '全部采用办理（逐笔重新核验）'));
  for (const link of dossier.adoptions) {
    const kind = ({ issued: '某一笔印码', resumed: '某次恢复判断', packed: '加工分装' })[link.type] ?? link.type;
    scope.append(node('option', {
      value: 'item:' + link.runId + ':' + link.seq,
    }, kind + ' · ' + (link.label || link.runId) + ' · #' + link.seq));
  }
  const save = button('从确切证据发起复查', { type: 'submit' });
  const form = node('form', { class: 'stack' },
    node('div', { class: 'grid' }, field('复查经办人', handler), field('发起现场分钟', at)),
    field('复查范围（按某一笔印码或恢复采用的收检判断）', scope),
    field('复查说明', note), save, result);
  bindSubmit(form, save, async values => {
    const raw = values.get('scope');
    const payload = {
      id: dossier.id, revision: dossier.revision, at: Number(values.get('at')),
      handler: values.get('handler'), note: values.get('note') || '经办人按确切凭证发起复查',
    };
    if (raw === 'all') payload.scope = { mode: 'all' };
    else {
      const [, runId, signingSeq] = raw.split(':');
      payload.scope = { mode: 'print', runId, adoptionSeq: Number(signingSeq) };
      // 恢复办理选项按其环节决定 mode。
      const link = dossier.adoptions.find(item => item.runId === runId && item.seq === Number(signingSeq));
      if (link?.type === 'resumed') payload.scope.mode = 'restoration';
    }
    await apply('recheck', payload);
  }, result, context.refresh, context.signal);
  return card(node('h2', {}, '经办人发起复查'),
    node('p', { class: 'muted' }, '系统按所选办理核对当前依据：若该处置仍引用被异议凭证，发起后立即暂停流通并挂上复查限制。'),
    form);
}

function directNoEffectForm(dossier, context) {
  const result = errorBox();
  const at = number('at', 0, 1439, Math.min(1439, (dossier.at ?? 800) + 10));
  const note = plain('note', 240);
  note.value = '核对完整历史与办理快照：该凭证仅时间相邻，未被任何办理采用，不影响当前处置。';
  const save = button('办结：凭证未被采用', { type: 'submit' });
  const form = node('form', { class: 'stack' },
    node('div', { class: 'grid' }, field('办结现场分钟', at)), field('办结说明', note), save, result);
  bindSubmit(form, save, values => apply('close', {
    id: dossier.id, revision: dossier.revision, at: Number(values.get('at')),
    decision: 'no_effect', note: values.get('note'),
  }), result, context.refresh, context.signal);
  return card(form);
}

function checkingPanel(dossier, context) {
  const recheck = dossier.recheck;
  const itemRows = (recheck?.items ?? []).map(item => [
    link(item.runId.slice(0, 18) + '…', '#run/' + item.runId),
    '#' + item.signingSeq + ' ' + ({ issued: '原印码', resumed: '恢复', packed: '分装' })[item.signingKind],
    item.state ? flag(item.state) : '—',
    item.stillCurrent ? '是（当前依据）' : '否（历史办理）',
    item.restrict ? message('已限制流通') : '无需限制',
  ]);
  const result = errorBox();
  const decision = menu('decision', DECISION_LABELS, 'basis_flagged');
  const at = number('at', 0, 1439, Math.min(1439, (recheck?.at ?? dossier.at ?? 800) + 10));
  const note = plain('note', 240);
  const evidence = node('input', { name: 'evidence', maxlength: '120',
    placeholder: '确认的另一份有效凭证，如 L-901#95（仅“准予恢复”需要）' });
  const save = button('办结复查并记录处置结论', { type: 'submit' });
  const form = node('form', { class: 'stack' },
    node('h2', {}, '重新核验处置并办结'),
    table('本次复查范围与处置', ['批次', '办理', '当时状态', '是否当前依据', '限制动作'], itemRows),
    node('div', { class: 'grid' }, field('复查结论', decision), field('办结现场分钟', at)),
    field('办结说明', note), field('另一份有效证据（批号#序号，多个用逗号）', evidence),
    save, result);
  bindSubmit(form, save, async values => {
    await apply('close', {
      id: dossier.id, revision: dossier.revision, at: Number(values.get('at')),
      decision: values.get('decision'), note: values.get('note') || undefined,
      evidence: values.get('evidence') || null,
    });
  }, result, context.refresh, context.signal);
  return card(form);
}

function closedPanel(dossier) {
  const findings = dossier.closed?.findings ?? [];
  const rows = findings.map(item => [
    link(item.runId.slice(0, 18) + '…', '#run/' + item.runId),
    '#' + item.signingSeq,
    ({
      print_challenged: '原印码依据受质疑（永久标注）', current_valid: '当前按有效恢复办理',
      restored: '已凭新证据恢复', restricted: '维持限制', sustained_archive: '维持质疑归档',
      dismissed: '异议不成立，解除限制', not_adopted: '未被采用', reviewed: '已核验',
    })[item.verdict] ?? item.verdict,
  ]);
  return card(node('h2', {}, '复查已办结'),
    message((DECISION_LABELS.find(([value]) => value === dossier.decision)?.[1]) ?? dossier.decision,
      dossier.decision === 'upheld'),
    dossier.closed?.note ? node('p', {}, dossier.closed.note) : null,
    rows.length ? table('逐笔处置核验结论', ['批次', '办理', '结论'], rows) : null,
    node('div', { class: 'actions' },
      link('在项目中打开原记录', '#record/' + dossier.credential.lotId + '/' + dossier.credential.seq, 'action'),
      link('下载单份复查凭据', '/v1/case/' + dossier.id + '/credential', 'action secondary')));
}

async function caseDesk(key, context) {
  const dossier = await load('case/' + key, context.signal);
  const heading = title('凭证复查案 ' + shortId(dossier.id),
    '异议凭证 ' + dossier.credential.lotId + ' #' + dossier.credential.seq + ' · 提交于 ' + clock(dossier.at),
    caseBadge(dossier.status));
  const panels = [heading, objectionCard(dossier), adoptionCard(dossier)];
  if (dossier.status === 'filed') {
    panels.push(dossier.adoptions.length ? startForm(dossier, context) : directNoEffectForm(dossier, context));
  } else if (dossier.status === 'checking') {
    panels.push(checkingPanel(dossier, context));
  } else {
    panels.push(closedPanel(dossier));
  }
  panels.push(card(node('div', { class: 'actions' }, link('返回复查台账', '#reviews', 'secondary'))));
  return panels.filter(Boolean);
}

export async function show(context) {
  if (context.key) return caseDesk(context.key, context);
  return caseList(context.signal);
}
