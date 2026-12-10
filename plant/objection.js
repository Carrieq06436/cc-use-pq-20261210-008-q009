import { randomUUID } from 'node:crypto';
import { current, credentialKey, demand, find, integer, optionalText, text, time } from './errors.js';

export const CASE_STATES = {
  filed: '已提交异议',
  checking: '复查中',
  closed: '复查已办结',
};

export const DECISIONS = {
  no_effect: '凭证未被采用，不影响当前处置',
  basis_flagged: '原印码依据受质疑，当前按有效恢复办理',
  restored: '确认另一份有效证据并完成复查，准予恢复',
  upheld: '异议成立，维持限制处置',
  rejected: '异议不成立，解除本次限制',
};

const ADOPTION_TYPES = new Set(['packed', 'issued', 'resumed']);

function credentialTarget(input) {
  const ref = input?.credential && typeof input.credential === 'object' ? input.credential : input;
  const lotId = ref.lotId ?? ref.lot ?? ref.id;
  const seq = ref.seq ?? ref.credentialSeq ?? ref.recordSeq;
  demand(typeof lotId === 'string' && /^L-[0-9A-Za-z]{1,24}$/.test(lotId),
    'credential_ref', '请指定确切的原料批次凭证');
  integer(seq, '凭证序号', 1, 1_000_000);
  return { lotId, seq: Number(seq) };
}

export function findCredentialEvent(log, lotId, seq) {
  const event = log.find(item => item.type === 'reviewed'
    && item.body?.id === lotId && item.seq === seq);
  demand(event, 'credential_missing', '在完整收检历史中找不到 ' + lotId + ' 的第 ' + seq + ' 份凭证', 404,
    { lot: lotId, seq });
  return event;
}

function sameReceipt(checkReview, credentialBody) {
  if (!checkReview || !credentialBody) return false;
  return checkReview.at === credentialBody.at
    && checkReview.note === credentialBody.note
    && (checkReview.sealNo ?? null) === (credentialBody.sealNo ?? null)
    && checkReview.measured === credentialBody.measured
    && checkReview.sealed === credentialBody.sealed;
}

export function checkMatchesCredential(check, lotId, seq, credentialBody) {
  if (!check || check.id !== lotId) return false;
  if (check.reviewSeq != null) return check.reviewSeq === seq;
  return sameReceipt(check.review, credentialBody);
}

export function adoptionsOf(log, lotId, seq, credentialBody) {
  const links = [];
  for (const event of log) {
    if (!ADOPTION_TYPES.has(event.type)) continue;
    const checks = event.body?.checks;
    if (!Array.isArray(checks)) continue;
    const hit = checks.find(check => checkMatchesCredential(check, lotId, seq, credentialBody));
    if (!hit) continue;
    links.push({
      seq: event.seq,
      type: event.type,
      runId: event.body.id,
      at: event.body.at,
      code: event.body.code ?? null,
      note: event.body.note ?? null,
      reviewSeq: hit.reviewSeq ?? seq,
    });
  }
  return links.sort((a, b) => a.seq - b.seq);
}

function challengeOf(state, lotId, seq) {
  const list = state.challenged?.get(credentialKey(lotId, seq)) ?? [];
  return list.length ? list[list.length - 1] : null;
}

export function challengeSummary(state, lotId, seq) {
  const mark = challengeOf(state, lotId, seq);
  if (!mark) return null;
  const ticket = state.cases?.get(mark.caseId);
  return { caseId: mark.caseId, status: mark.status, decision: mark.decision ?? ticket?.decision ?? null };
}

function caseSummary(c) {
  return {
    id: c.id, status: c.status, decision: c.decision ?? null, at: c.at, closedAt: c.closedAt ?? null,
    reporter: c.reporter ?? null, reason: c.reason, correctSeal: c.correctSeal ?? null,
    credential: c.credential, adoptions: c.adoptions ?? [],
    currentBasisRunIds: c.currentBasisRunIds ?? [],
  };
}

export function fileObjection(state, input, log) {
  const { lotId, seq } = credentialTarget(input);
  find(state.lots, lotId);
  const credential = findCredentialEvent(log, lotId, seq);
  const at = time(input.at);
  const reporter = typeof input.reporter === 'string' && input.reporter.trim()
    ? text(input.reporter, '提交人', 40) : '当班质检员';
  const reason = text(input.reason, '异议理由', 200);
  const correctSeal = optionalText(input.correctSeal ?? input.reportedSeal, '封签号码更正', 40);
  const adoptions = adoptionsOf(log, lotId, seq, credential.body);
  const currentBasisRunIds = [];
  for (const link of adoptions) {
    const run = state.runs.get(link.runId);
    const latest = run?.signings?.[run.signings.length - 1];
    if (latest && Array.isArray(latest.checks)
      && latest.checks.some(check => checkMatchesCredential(check, lotId, seq, credential.body))) {
      currentBasisRunIds.push(link.runId);
    }
  }
  const id = 'R-' + randomUUID();
  return {
    type: 'objection',
    body: {
      id, at, reporter, reason, correctSeal,
      credential: {
        lotId, seq, at: credential.body.at, measured: credential.body.measured,
        sealed: credential.body.sealed, sealNo: credential.body.sealNo ?? null,
        note: credential.body.note, issues: credential.body.issues ?? [],
        address: '#record/' + lotId + '/' + seq,
      },
      adoptions,
      currentBasisRunIds: [...new Set(currentBasisRunIds)],
      impacted: [...new Set(adoptions.map(link => link.runId))],
      status: 'filed',
    },
  };
}

function resolveScope(input, ticket) {
  const scope = input.scope && typeof input.scope === 'object' ? input.scope : { mode: input.scope ?? 'all' };
  const mode = scope.mode ?? 'all';
  demand(['all', 'print', 'restoration'].includes(mode), 'scope', '复查范围须为全部办理、某笔印码或某次恢复判断');
  if (mode === 'all') return { mode };
  const runId = text(scope.runId ?? input.runId, '批次编号', 64);
  demand(/^P-[0-9a-f-]{36}$/.test(runId), 'scope', '批次编号格式无效');
  const kind = mode === 'print' ? 'issued' : 'resumed';
  let link = ticket.adoptions.find(item => item.runId === runId && item.type === kind);
  if (scope.adoptionSeq != null) {
    const wanted = integer(scope.adoptionSeq, '办理序号', 1, 1_000_000);
    link = ticket.adoptions.find(item => item.runId === runId && item.seq === wanted) ?? link;
  }
  demand(link, 'scope', '该凭证在所选批次没有可核验的' + (kind === 'issued' ? '原印码办理' : '恢复办理'));
  return { mode, runId, signingSeq: link.seq, signingKind: kind };
}

export function startRecheck(state, input, log) {
  const ticket = find(state.cases, input.id);
  current(ticket, input.revision);
  demand(ticket.status === 'filed', 'case_state', '该复查案已发起或已办结，不能重复发起', 409,
    { status: ticket.status });
  const at = time(input.at);
  const handler = typeof input.handler === 'string' && input.handler.trim()
    ? text(input.handler, '复查经办人', 40) : '复查经办人';
  const note = text(input.note ?? '经办人按确切凭证发起复查', '复查说明', 200);
  const scope = resolveScope(input, ticket);
  const selected = ticket.adoptions.filter(link => scope.mode === 'all'
    || (link.runId === scope.runId && link.seq === scope.signingSeq));
  demand(selected.length > 0, 'scope', '所选范围没有采用该凭证的办理记录');
  const items = selected.map(link => {
    const run = state.runs.get(link.runId);
    const signing = run?.signings?.find(item => item.seq === link.seq);
    const refCheck = signing?.checks?.find(check =>
      checkMatchesCredential(check, ticket.credential.lotId, ticket.credential.seq, ticket.credential));
    const credentialSeq = refCheck?.reviewSeq ?? ticket.credential.seq;
    const stillCurrent = Boolean(run?.signings?.length && run.signings[run.signings.length - 1].seq === link.seq);
    const restrict = stillCurrent && ['live', 'suspended'].includes(run?.state);
    return {
      runId: link.runId, signingSeq: link.seq, signingKind: link.type,
      credentialLot: ticket.credential.lotId, credentialSeq,
      state: run?.state ?? null, stillCurrent, restrict,
    };
  });
  const restricted = items.filter(item => item.restrict).map(item => item.runId);
  return {
    type: 'recheck_started',
    body: {
      id: ticket.id, at, handler, note, scope, items, restricted,
    },
  };
}

function parseEvidence(value, log) {
  const raw = Array.isArray(value) ? value : (typeof value === 'string' && value.trim()
    ? value.split(/[，,;\s]+/) : []);
  const evidence = [];
  for (const entry of raw) {
    if (!entry) continue;
    const match = /^(L-[0-9A-Za-z]+)#(\d+)$/.exec(typeof entry === 'string' ? entry : entry.ref ?? '');
    demand(match, 'evidence', '有效证据须写成 原料批号#凭证序号，例如 L-901#95');
    const lotId = match[1];
    const seq = Number(match[2]);
    const event = findCredentialEvent(log, lotId, seq);
    demand((event.body.issues ?? []).length === 0, 'evidence', '另一份证据凭证本身仍有异常，不能作为有效证据');
    evidence.push({ lotId, seq, at: event.body.at, note: event.body.note, sealNo: event.body.sealNo ?? null });
  }
  return evidence;
}

export function closeReview(state, input, log) {
  const ticket = find(state.cases, input.id);
  current(ticket, input.revision);
  const at = time(input.at);
  const decision = text(input.decision, '复查结论', 24);
  demand(Object.hasOwn(DECISIONS, decision), 'decision', '请选择有效的复查结论');
  // 没有任何办理采用的相邻凭证：经办人可直接办结为“不影响”，不必发起处置复查。
  if (ticket.status === 'filed') {
    demand(decision === 'no_effect' && (ticket.adoptions ?? []).length === 0,
      'case_state', '该复查案须先由经办人发起复查，再办结结论', 409, { status: ticket.status });
  } else {
    demand(ticket.status === 'checking', 'case_state', '只有复查中的案件可以办结', 409,
      { status: ticket.status });
  }
  const note = text(input.note ?? DECISIONS[decision], '复查办结说明', 240);
  const evidence = decision === 'restored' ? parseEvidence(input.evidence, log) : [];
  if (decision === 'restored') {
    demand(evidence.length > 0, 'evidence', '恢复前必须确认另一份无异常的有效收检凭证');
  }
  const previous = ticket.recheck?.items ?? [];
  const findings = previous.map(item => {
    let verdict = 'reviewed';
    if (decision === 'restored') verdict = 'restored';
    else if (decision === 'rejected') verdict = 'dismissed';
    else if (decision === 'upheld') verdict = item.stillCurrent ? 'restricted' : 'sustained_archive';
    else if (decision === 'basis_flagged') {
      verdict = item.signingKind === 'issued' ? 'print_challenged' : 'current_valid';
    } else if (decision === 'no_effect') verdict = 'not_adopted';
    return { ...item, verdict };
  });
  const releasedRuns = decision === 'restored' || decision === 'rejected'
    ? [...new Set(previous.filter(item => item.restrict).map(item => item.runId))] : [];
  return {
    type: 'review_closed',
    body: {
      id: ticket.id, at, decision, note, evidence, findings, releasedRuns,
    },
  };
}

export function assertRecoveryGate(state, run, checks) {
  if (run.objectionHold) {
    const ticket = state.cases.get(run.objectionHold.caseId);
    demand(ticket && ticket.status === 'closed' && ticket.decision === 'restored',
      'objection_hold',
      '该批次仍在凭证异议复查限制中：须确认另一份有效证据并办结复查（结论为准予恢复）后才能恢复流通',
      409, { caseId: run.objectionHold.caseId });
  }
  for (const check of checks ?? []) {
    const mark = challengeOf(state, check.id, check.reviewSeq ?? -1);
    if (!mark) continue;
    const ticket = state.cases.get(mark.caseId);
    const blocking = mark.status !== 'closed' || ticket?.decision === 'upheld';
    demand(!blocking, 'objection_open',
      '当前恢复判断仍引用被异议的凭证 ' + check.id + '#' + check.reviewSeq
        + '，请先完成复查并改用其他有效证据', 409, { caseId: mark.caseId, lot: check.id, seq: check.reviewSeq });
  }
}

function credentialItem(event) {
  return {
    seq: event.seq, at: event.body.at, measured: event.body.measured,
    sealed: event.body.sealed, sealNo: event.body.sealNo ?? null,
    note: event.body.note, issues: event.body.issues ?? [],
  };
}

export function credentialView(state, log, lotId, seq) {
  find(state.lots, lotId);
  const event = findCredentialEvent(log, lotId, seq);
  const adoptions = adoptionsOf(log, lotId, seq, event.body)
    .map(link => ({ ...link, label: state.runs.get(link.runId)?.label ?? null,
      state: state.runs.get(link.runId)?.state ?? null }));
  const key = credentialKey(lotId, seq);
  const cases = (state.challenged.get(key) ?? [])
    .map(mark => state.cases.get(mark.caseId))
    .filter(Boolean).map(caseSummary);
  const twins = log.filter(item => item.type === 'reviewed'
    && item.body?.id === lotId && item.body.at === event.body.at && item.seq !== seq)
    .map(credentialItem);
  return {
    credential: { ...credentialItem(event), lotId, product: state.lots.get(lotId).product,
      address: '#record/' + lotId + '/' + seq },
    twins, adoptions, cases,
  };
}

export function credentialsPage(state, log, lotId, query = {}) {
  const lot = find(state.lots, lotId);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const before = query.before ? integer(Number(query.before), '游标序号', 1, 1_000_000) : null;
  const all = log.filter(item => item.type === 'reviewed' && item.body?.id === lotId);
  const filtered = before ? all.filter(item => item.seq < before) : all;
  const page = filtered.slice(-limit).reverse();
  const oldest = page.length ? page[page.length - 1].seq : null;
  return {
    lotId, product: lot.product, total: all.length, limit,
    items: page.map(credentialItem),
    nextBefore: filtered.length > page.length ? oldest : null,
  };
}

export function casesView(state) {
  return [...state.cases.values()].map(caseSummary).sort((a, b) => b.revision - a.revision);
}

export function caseDossier(state, log, id) {
  const ticket = find(state.cases, id);
  const credential = credentialView(state, log, ticket.credential.lotId, ticket.credential.seq);
  const runs = ticket.adoptions.map(link => {
    const run = state.runs.get(link.runId);
    return { runId: link.runId, label: run?.label ?? null, state: run?.state ?? null,
      revision: run?.revision ?? null };
  });
  return { ...caseSummary(ticket), revision: ticket.revision, recheck: ticket.recheck ?? null,
    closed: ticket.closedBody ?? null, credentialDetail: credential, runs };
}

export function caseCredentialReceipt(state, log, id, origin = '') {
  const dossier = caseDossier(state, log, id);
  const recordPath = dossier.credential.address;
  return {
    kind: '本地演练·单份凭证复查凭据',
    caseId: dossier.id,
    status: dossier.status,
    decision: dossier.decision,
    decisionText: dossier.decision ? DECISIONS[dossier.decision] : null,
    submittedAt: dossier.at,
    closedAt: dossier.closedAt,
    reporter: dossier.reporter,
    reason: dossier.reason,
    credential: dossier.credential.credential,
    recordPath,
    recordUrl: origin ? origin + '/' + recordPath : recordPath,
    adoptions: dossier.adoptions,
    findings: dossier.closed?.findings ?? dossier.recheck?.items ?? [],
    note: dossier.closed?.note ?? dossier.recheck?.note ?? null,
  };
}
