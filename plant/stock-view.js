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

export function workOrder(state, run) {
  const sourceChecks = run.inputs.map(input => {
    const lot = state.lots.get(input.id);
    return {
      id: lot.id, state: lot.state,
      at: lot.review?.at, issues: lot.review?.issues ?? [],
    };
  });
  const blockers = sourceChecks.filter(item => item.state !== 'accepted');
  return { ...run, sourceChecks, blockers };
}
