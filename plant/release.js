import { createHash, randomBytes } from 'node:crypto';
import { current, demand, find, text, time } from './errors.js';
import { acceptedInputs } from './intake.js';
import { assertRecoveryGate } from './objection.js';

function checkedRun(state, input, status) {
  const run = find(state.runs, input.id);
  current(run, input.revision);
  demand(run.state === status, 'state', '该批次当前状态不可执行此操作', 409);
  const at = time(input.at);
  demand(at >= run.lastAt, 'chronology', '不得早于该批次最新决定');
  const note = text(input.note, '办理依据');
  return { run, at, note };
}

function factsOf(run, checks, at) {
  const checked = new Map(checks.map(({ id, review }) => [id, review]));
  return {
    production: run.id, product: run.product, units: run.units, weight: run.net,
    issuedAt: at, packedAt: run.at,
    origins: run.inputs.map(row => ({
      id: row.id, source: row.source, township: row.township, grams: row.grams,
      receivedCheckAt: checked.get(row.id).at,
    })),
    testedAt: run.test.at,
  };
}

export function issue(state, input) {
  const { run, note, at } = checkedRun(state, input, 'checked');
  const checks = acceptedInputs(state, run.inputs, at);
  assertRecoveryGate(state, run, checks);
  const facts = factsOf(run, checks, at);
  const digest = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
  const code = 'XT-' + randomBytes(6).toString('hex').toUpperCase();
  return { type: 'issued', body: { id: run.id, code, at, note, facts, digest, checks } };
}

export function restart(state, input) {
  const { run, at, note } = checkedRun(state, input, 'suspended');
  const checks = acceptedInputs(state, run.inputs, at);
  assertRecoveryGate(state, run, checks);
  return { type: 'resumed', body: { id: run.id, at, note, checks } };
}

export function withdraw(state, input) {
  const before = find(state.runs, input.id);
  demand(before.tag && before.state !== 'withdrawn', 'state', '该批次无有效的公开码可撤回', 409);
  const { run, at, note } = checkedRun(state, input, before.state);
  return { type: 'withdrawn', body: { id: run.id, at, note } };
}
