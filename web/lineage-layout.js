export function groupHistory(timeline) {
  const grouped = new Map();
  for (const item of timeline) {
    const rows = grouped.get(item.id) ?? [];
    rows.push(item);
    grouped.set(item.id, rows);
  }
  for (const group of grouped.values()) group.sort((a, b) => a.seq - b.seq);
  return grouped;
}

export function layoutGraph(graph) {
  const history = groupHistory(graph.timeline);
  const sources = graph.inputs.map(input => ({
    id: input.id,
    name: input.township + ' · ' + input.source,
    grams: input.grams,
    balance: input.remaining,
    state: input.currentState,
    entries: history.get(input.id) || [],
  })).sort((a, b) => b.grams - a.grams || a.id.localeCompare(b.id));
  const outputs = graph.outputs.map(row => {
    const share = graph.batch.mass ? 100 * row.grams / graph.batch.mass : 0;
    return { ...row, share };
  });
  return {
    sources, outputs,
    batchHistory: (history.get(graph.batch.id) || []).sort((a, b) => b.seq - a.seq),
    issueCount: graph.timeline.filter(event => event.affected).length,
  };
}
