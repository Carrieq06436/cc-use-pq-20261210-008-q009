import { DatabaseSync } from 'node:sqlite';
import { initialIntake, reviewLot } from './intake.js';
import { makeRun, testRun } from './packing.js';
import { issue, restart, withdraw } from './release.js';
import { closeReview, caseDossier, caseCredentialReceipt, casesView, credentialView, credentialsPage, fileObjection, startRecheck } from './objection.js';
import { demand, find, key } from './errors.js';
import { assertBalance, publicTag, replay, verifyReleaseLinks } from './projection.js';
import { traceGraph, runLedger } from './audit.js';
import { intakeSummary, workOrder, runPageView } from './stock-view.js';

const commands = {
  review: reviewLot,
  pack: makeRun,
  test: testRun,
  issue,
  restart,
  withdraw,
  object: fileObjection,
  objection: fileObjection,
  dispute: fileObjection,
  recheck: startRecheck,
  close: closeReview,
  conclude: closeReview,
  resolve: closeReview,
  finish: closeReview,
};

function signature(action, payload) {
  function ordered(value) {
    if (Array.isArray(value)) return value.map(ordered);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map(name => [name, ordered(value[name])]));
    }
    return value;
  }
  return JSON.stringify([action, ordered(payload)]);
}

function answerState(state, id) {
  const target = state.runs.get(id) ?? state.lots.get(id) ?? state.cases.get(id);
  return target?.state ?? target?.status;
}

export function createLog(path, seed = initialIntake()) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS operations (
      seq INTEGER PRIMARY KEY, type TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS receipts (
      request TEXT PRIMARY KEY, signature TEXT NOT NULL, return_value TEXT NOT NULL
    );
  `);
  const insert = db.prepare('INSERT INTO operations (type, body) VALUES (?, ?)');
  const read = db.prepare('SELECT seq,type,body FROM operations ORDER BY seq');
  const look = db.prepare('SELECT signature,return_value AS response FROM receipts WHERE request=?');
  const receipt = db.prepare('INSERT INTO receipts VALUES (?, ?, ?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT seq FROM operations LIMIT 1').get()) {
      for (const { type, body } of seed) insert.run(type, JSON.stringify(body));
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  function history() {
    return read.all().map(event => ({ ...event, body: JSON.parse(event.body) }));
  }

  function apply(action, token, input) {
    key(token);
    demand(Object.hasOwn(commands, action), 'command', '未知业务操作', 404);
    const stamp = signature(action, input);
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = look.get(token);
      if (prior) {
        demand(prior.signature === stamp, 'receipt', '该请求编号已用于其他操作', 409);
        db.exec('COMMIT');
        return JSON.parse(prior.response);
      }
      const log = history();
      const event = commands[action](replay(log), input, log);
      const seq = Number(insert.run(event.type, JSON.stringify(event.body)).lastInsertRowid);
      const state = replay([...log, { ...event, seq }]);
      assertBalance(state);
      verifyReleaseLinks(state);
      const answer = { seq, entity: event.body.id, state: answerState(state, event.body.id),
        ...(event.body.code && { code: event.body.code }),
        ...(event.body.impacted && { affected: event.body.impacted }),
        ...(event.body.restricted && { restricted: event.body.restricted }) };
      receipt.run(token, stamp, JSON.stringify(answer));
      db.exec('COMMIT');
      return answer;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const fresh = () => replay(history());
  return {
    apply, history,
    lots: () => intakeSummary(fresh()),
    board: () => [...fresh().runs.values()].reverse().map(({ id, label, product, state, units, tag }) => ({
      id, label, product, state, units, tag,
    })),
    run: id => {
      const state = fresh();
      return workOrder(state, find(state.runs, id));
    },
    runView: id => {
      const state = fresh();
      return runPageView(workOrder(state, find(state.runs, id)));
    },
    trace: code => publicTag(fresh(), code),
    graph: id => {
      const log = history();
      return traceGraph(replay(log), log, id);
    },
    ledger: id => runLedger(history(), id),
    cases: () => casesView(fresh()),
    case: id => caseDossier(fresh(), history(), id),
    caseCredential: (id, origin) => caseCredentialReceipt(fresh(), history(), id, origin),
    credential: (lotId, seq) => credentialView(fresh(), history(), lotId, seq),
    credentials: (lotId, query) => credentialsPage(fresh(), history(), lotId, query),
    close: () => db.close(),
  };
}
