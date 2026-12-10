import { find } from './errors.js';
import { events as names, simulatedDay } from './rules.js';

export function traceGraph(state, eventLog, id) {
  const run = find(state.runs, id);
  const lotIds = new Set(run.inputs.map(item => item.id));
  const timeline = eventLog.filter(({ body }) => body.id === id || lotIds.has(body.id));
  return {
    batch: { id, label: run.label, product: run.product, state: run.state, mass: run.total },
    inputs: run.inputs.map(input => {
      const lot = state.lots.get(input.id);
      return { ...input, remaining: lot.remaining, review: lot.review?.at, currentState: lot.state };
    }),
    outputs: [{ kind: '包装', grams: run.net }, { kind: '副产留存', grams: run.kept }, { kind: '过程损耗', grams: run.loss }],
    timeline: timeline.map(({ type, body, seq }) => ({
      seq, type, id: body.id, at: body.at, note: body.note, issues: body.issues || [],
      affected: body.impacted?.includes(id) ?? false,
    })),
  };
}

function cell(value) {
  const raw = String(value ?? '');
  const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function auditCsv(graph) {
  const rows = [
    ['模拟工作日', simulatedDay], ['生产批次', graph.batch.id], ['批次名称', graph.batch.label],
    ['原料批次', '产地', '农户组', '本批使用克数', '当前剩余克数'],
    ...graph.inputs.map(input => [input.id, input.township, input.source, input.grams, input.remaining]),
    [], ['去向', '克数'], ...graph.outputs.map(row => [row.kind, row.grams]),
    [], ['处理顺序', '事件', '对象', '现场分钟', '凭据', '异常', '影响本批'],
    ...graph.timeline.map(event => [event.seq, names[event.type], event.id, event.at, event.note,
      event.issues.join('；'), event.affected ? '是' : '']),
  ];
  return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
