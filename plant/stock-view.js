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
    ...lot,
    ledger: lot.ledger.length,
    review: lot.review && {
      ...lot.review,
      ...disputeFlags(state, lot.review.receipt),
    },
    allocations: (usage.get(lot.id) ?? []).reverse(),
  }));
}

function disputeFlags(state, receipt) {
  const records = state.disputes.get(receipt);
  if (!records || records.length === 0) return { disputed: false, open: false };
  return { disputed: true, open: records.some(item => item.status === 'open') };
}

export function workOrder(state, run) {
  const sourceChecks = run.inputs.map(input => {
    const lot = state.lots.get(input.id);
    return {
      id: lot.id, state: lot.state,
      at: lot.review?.at, issues: lot.review?.issues ?? [],
      receipt: lot.review?.receipt ?? null,
      ...(lot.review ? disputeFlags(state, lot.review.receipt) : { disputed: false, open: false }),
    };
  });
  const blockers = sourceChecks.filter(item => item.state !== 'accepted' || item.open);
  const evidence = (run.evidence ?? []).map(decision => ({
    kind: decision.kind,
    at: decision.at,
    note: decision.note,
    checks: decision.checks.map(check => ({ ...check, ...disputeFlags(state, check.receipt) })),
  }));
  return { ...run, sourceChecks, blockers, evidence };
}
