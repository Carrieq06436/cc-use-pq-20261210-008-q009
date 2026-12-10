import { credentialKey, demand, find } from './errors.js';

function mark(item, revision) {
  item.revision = revision;
}

const handlers = {
  intake(state, body, seq) {
    state.lots.set(body.id, { ...body, remaining: body.grams, state: 'pending', revision: seq });
  },
  reviewed(state, body, seq) {
    const lot = state.lots.get(body.id);
    lot.review = body;
    lot.reviewSeq = seq;
    lot.state = body.issues.length ? 'held' : 'accepted';
    mark(lot, seq);
    for (const id of body.impacted ?? []) {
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
    state.runs.set(body.id, { ...body, state: 'prepared', revision: seq, lastAt: body.at, signings: [] });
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
    run.signings.push({ seq, kind: 'issued', at: body.at, code: body.code, note: body.note, checks: body.checks });
    state.tags.set(body.code, { run: run.id, facts: body.facts, digest: body.digest, checks: body.checks });
    mark(run, seq);
  },
  resumed(state, body, seq) {
    const run = state.runs.get(body.id);
    run.state = 'live';
    run.lastAt = body.at;
    run.recoveredAt = body.at;
    run.signings.push({ seq, kind: 'resumed', at: body.at, note: body.note, checks: body.checks });
    mark(run, seq);
  },
  withdrawn(state, body, seq) {
    const run = state.runs.get(body.id);
    run.state = 'withdrawn';
    run.lastAt = body.at;
    mark(run, seq);
  },
  objection(state, body, seq) {
    const ticket = { ...body, status: 'filed', revision: seq };
    state.cases.set(body.id, ticket);
    const key = credentialKey(body.credential.lotId, body.credential.seq);
    const marks = state.challenged.get(key) ?? [];
    marks.push({ caseId: body.id, status: 'filed', decision: null, at: body.at });
    state.challenged.set(key, marks);
  },
  recheck_started(state, body, seq) {
    const ticket = state.cases.get(body.id);
    ticket.status = 'checking';
    ticket.recheck = body;
    mark(ticket, seq);
    for (const item of body.items ?? []) {
      if (!item.restrict) continue;
      const run = state.runs.get(item.runId);
      if (run && ['live', 'suspended'].includes(run.state)) {
        run.state = 'suspended';
        run.lastAt = body.at;
        run.objectionHold = {
          caseId: body.id, credentialLot: item.credentialLot, credentialSeq: item.credentialSeq,
          at: body.at, reason: '凭证异议复查限制',
        };
        mark(run, seq);
      }
    }
  },
  review_closed(state, body, seq) {
    const ticket = state.cases.get(body.id);
    ticket.status = 'closed';
    ticket.decision = body.decision;
    ticket.closedBody = body;
    ticket.closedAt = body.at;
    mark(ticket, seq);
    for (const marks of state.challenged.values()) {
      for (const mark of marks) {
        if (mark.caseId === body.id) {
          mark.status = 'closed';
          mark.decision = body.decision;
        }
      }
    }
    if (body.decision === 'restored' || body.decision === 'rejected') {
      for (const runId of body.releasedRuns ?? []) {
        const run = state.runs.get(runId);
        if (run?.objectionHold?.caseId === body.id) delete run.objectionHold;
      }
    }
  },
};

export function replay(events) {
  const state = { lots: new Map(), runs: new Map(), tags: new Map(), cases: new Map(), challenged: new Map() };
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
  const printChallenged = (tag.checks ?? []).some(check =>
    state.challenged.has(credentialKey(check.id, check.reviewSeq ?? -1)));
  return {
    code, facts: tag.facts, digest: tag.digest,
    status: run.state, message: message[run.state], lastDecision: run.lastAt,
    printBasis: { challenged: printChallenged },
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
      throw new Error('印码事实与生产记录冲突 ' + code);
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
  }
}
