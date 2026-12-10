import { demand, find } from './errors.js';

function mark(item, revision) {
  item.revision = revision;
}

function ensureLedger(lot) {
  if (!lot.ledger) lot.ledger = [];
  return lot.ledger;
}

function attachReceipt(lot, body) {
  const ledger = ensureLedger(lot);
  if (!body.receipt) body.receipt = lot.id + '-R-' + String(ledger.length + 1).padStart(3, '0');
}

const handlers = {
  intake(state, body, seq) {
    state.lots.set(body.id, { ...body, remaining: body.grams, state: 'pending', revision: seq, ledger: [] });
  },
  reviewed(state, body, seq) {
    const lot = state.lots.get(body.id);
    attachReceipt(lot, body, seq);
    lot.ledger.push({
      receipt: body.receipt, seq, at: body.at, measured: body.measured,
      sealed: body.sealed, note: body.note, issues: body.issues,
    });
    lot.review = body;
    lot.state = body.issues.length ? 'held' : 'accepted';
    mark(lot, seq);
    for (const id of body.impacted) {
      const run = state.runs.get(id);
      run.state = 'suspended';
      run.lastAt = body.at;
      run.stop = { lot: body.id, at: body.at, issues: body.issues };
      mark(run, seq);
    }
  },
  packed(state, body, seq) {
    for (const input of body.inputs) {
      const lot = state.lots.get(input.id);
      lot.remaining -= input.grams;
      mark(lot, seq);
    }
    state.runs.set(body.id, { ...body, state: 'prepared', revision: seq, lastAt: body.at });
  },
  tested(state, body, seq) {
    const run = state.runs.get(body.id);
    run.test = body;
    run.state = body.issues.length ? 'failed' : 'checked';
    run.lastAt = body.at;
    mark(run, seq);
  },
  issued(state, body, seq) {
    const run = state.runs.get(body.id);
    run.tag = body.code;
    run.state = 'live';
    run.lastAt = body.at;
    run.evidence = [...(run.evidence ?? []), {
      kind: 'issued', at: body.at, note: body.note, checks: body.checks.map(check => ({
        id: check.id, grams: run.inputs.find(input => input.id === check.id)?.grams ?? 0,
        receipt: check.review.receipt, at: check.review.at,
      })),
    }];
    state.tags.set(body.code, { run: run.id, facts: body.facts, digest: body.digest });
    mark(run, seq);
  },
  resumed(state, body, seq) {
    const run = state.runs.get(body.id);
    run.state = 'live';
    run.lastAt = body.at;
    run.recoveredAt = body.at;
    delete run.stop;
    run.evidence = [...(run.evidence ?? []), {
      kind: 'resumed', at: body.at, note: body.note, checks: body.checks.map(check => ({
        id: check.id, grams: run.inputs.find(input => input.id === check.id)?.grams ?? 0,
        receipt: check.review.receipt, at: check.review.at,
      })),
    }];
    mark(run, seq);
  },
  withdrawn(state, body, seq) {
    const run = state.runs.get(body.id);
    run.state = 'withdrawn';
    run.lastAt = body.at;
    mark(run, seq);
  },
  disputed(state, body, seq) {
    const lot = state.lots.get(body.id);
    if (!state.disputes.has(body.receipt)) state.disputes.set(body.receipt, []);
    state.disputes.get(body.receipt).push({
      seq, receipt: body.receipt, at: body.at, note: body.note, status: 'open', replacement: null,
    });
    mark(lot, seq);
    for (const id of body.impacted) {
      const run = state.runs.get(id);
      if (run.state !== 'live') continue;
      run.state = 'suspended';
      run.lastAt = body.at;
      run.stop = { receipt: body.receipt, at: body.at, issues: [] };
      mark(run, seq);
    }
  },
  rechecked(state, body, seq) {
    const lot = state.lots.get(body.id);
    const records = state.disputes.get(body.receipt);
    const target = [...records].reverse().find(item => item.status === 'open');
    target.status = 'cleared';
    target.clearedAt = body.at;
    target.replacement = body.replacement;
    target.resolveSeq = seq;
    target.resolveNote = body.note;
    mark(lot, seq);
    for (const run of state.runs.values()) {
      if (run.state !== 'suspended' || run.stop?.receipt !== body.receipt) continue;
      const stillHeld = run.evidence?.some(decision => decision.checks.some(check =>
        state.disputes.get(check.receipt)?.some(item => item.status === 'open')));
      if (!stillHeld) run.stop = { receipt: body.receipt, at: run.stop.at, awaitingRestart: true };
    }
  },
};
export function replay(events) {
  const state = { lots: new Map(), runs: new Map(), tags: new Map(), disputes: new Map() };
  for (const { type, body, seq } of events) handlers[type](state, body, seq);
  return state;
}

export function assertBalance(state) {
  const seen = new Map();
  for (const run of state.runs.values()) {
    if (run.total !== run.net + run.kept + run.loss
        || run.total !== run.inputs.reduce((sum, input) => sum + input.grams, 0)) {
      throw new Error('生产质量账不平 ' + run.id);
    }
    for (const input of run.inputs) seen.set(input.id, (seen.get(input.id) ?? 0) + input.grams);
  }
  for (const lot of state.lots.values()) {
    if (lot.remaining < 0 || lot.remaining + (seen.get(lot.id) ?? 0) !== lot.grams) {
      throw new Error('原料质量账不平 ' + lot.id);
    }
  }
}

export function publicTag(state, code) {
  const tag = find(state.tags, code);
  const run = state.runs.get(tag.run);
  const message = {
    live: '该包装批次当前可以流通。',
    suspended: '该包装批次暂停流通，请联系购买门店核对处置。',
    withdrawn: '该包装批次的放行已撤回，请联系购买门店。',
  };
  demand(Object.hasOwn(message, run.state), 'state', '无法提供该查询码的公开状态', 404);
  return {
    code, facts: tag.facts, digest: tag.digest,
    status: run.state, message: message[run.state], lastDecision: run.lastAt,
  };
}

export function verifyReleaseLinks(state) {
  const tagged = new Set();
  for (const [code, record] of state.tags) {
    const run = state.runs.get(record.run);
    if (!run || run.tag !== code || tagged.has(run.id)) {
      throw new Error('公开码与实物批次关系异常 ' + code);
    }
    if (record.facts.production !== run.id || record.facts.units !== run.units
        || record.facts.product !== run.product || record.facts.weight !== run.net) {
      throw new Error('印码事实与实物批次关系冲突 ' + code);
    }
    tagged.add(run.id);
  }
  for (const run of state.runs.values()) {
    if (Boolean(run.tag) !== tagged.has(run.id)) {
      throw new Error('印码记录缺失 ' + run.id);
    }
    if (run.state === 'live' && run.inputs.some(input => state.lots.get(input.id)?.state !== 'accepted')) {
      throw new Error('当前放行批次含未通过收检的原料 ' + run.id);
    }
    if (run.state === 'live') {
      const basis = run.evidence?.[run.evidence.length - 1];
      const open = basis?.checks.some(check =>
        state.disputes.get(check.receipt)?.some(item => item.status === 'open'));
      if (open) throw new Error('当前放行批次引用了仍在复查的凭证 ' + run.id);
    }
  }
}
