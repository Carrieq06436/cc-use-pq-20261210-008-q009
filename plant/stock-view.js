import { challengeSummary } from './objection.js';

export function intakeSummary(state) {
  const usage = new Map();
  for (const run of state.runs.values()) {
    for (const input of run.inputs) {
      const descendants = usage.get(input.id) ?? [];
      descendants.push({
        id: run.id, label: run.label, grams: input.grams,
        status: run.state, printed: Boolean(run.tag),
      });
      usage.set(input.id, descendants);
    }
  }
  return [...state.lots.values()].map(lot => ({
    ...lot, allocations: (usage.get(lot.id) ?? []).reverse(),
  }));
}

function signingView(state, signing) {
  return {
    seq: signing.seq, kind: signing.kind, at: signing.at, code: signing.code ?? null, note: signing.note ?? null,
    credentials: (signing.checks ?? []).map(check => ({
      lotId: check.id,
      seq: check.reviewSeq ?? null,
      at: check.review?.at ?? null,
      note: check.review?.note ?? null,
      sealNo: check.review?.sealNo ?? null,
      challenge: check.reviewSeq != null ? challengeSummary(state, check.id, check.reviewSeq) : null,
    })),
  };
}

export function workOrder(state, run) {
  const sourceChecks = run.inputs.map(input => {
    const lot = state.lots.get(input.id);
    return {
      id: lot.id, state: lot.state,
      at: lot.review?.at, issues: lot.review?.issues ?? [],
    };
  });
  const blockers = sourceChecks.filter(item => item.state !== 'accepted');
  const caseLinks = [...state.cases.values()]
    .filter(ticket => (ticket.adoptions ?? []).some(link => link.runId === run.id)
      || (ticket.recheck?.items ?? []).some(item => item.runId === run.id)
      || (ticket.closedBody?.findings ?? []).some(item => item.runId === run.id))
    .map(ticket => ({ id: ticket.id, status: ticket.status, decision: ticket.decision ?? null }));
  return {
    ...run,
    signings: (run.signings ?? []).map(signing => signingView(state, signing)),
    sourceChecks, blockers, caseLinks,
    objectionHold: run.objectionHold ?? null,
  };
}

// 内部批次页的 HTTP 投影：保留页面所需字段，去掉事件里的完整 checks 快照；
// stop 仅在暂停页提示中使用，非暂停批次不下发。领域层 log.run 仍返回完整工单。
export function runPageView(order) {
  const { checks: _checks, ...view } = order;
  if (view.state !== 'suspended') delete view.stop;
  return view;
}
