import { demand, find } from './errors.js';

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
    state.tags.set(body.code, { run: run.id, facts: body.facts, digest: body.digest });
    mark(run, seq);
  },
  resumed(state, body, seq) {
    const run = state.runs.get(body.id);
    run.state = 'live';
    run.lastAt = body.at;
    run.recoveredAt = body.at;
    mark(run, seq);
  },
  withdrawn(state, body, seq) {
    const run = state.runs.get(body.id);
    run.state = 'withdrawn';
    run.lastAt = body.at;
    mark(run, seq);
  },
};

export function replay(events) {
  const state = { lots: new Map(), runs: new Map(), tags: new Map() };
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
