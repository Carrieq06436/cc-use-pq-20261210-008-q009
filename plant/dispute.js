import { demand, text, time } from './errors.js';

export function receiptKey(value) {
  demand(typeof value === 'string' && /^L-\d{3}-R-\d{3}$/.test(value), 'receipt', '收检凭证编号格式无效');
  return value;
}

function receiptOf(state, value) {
  const key = receiptKey(value);
  const [lotId, ordinalText] = key.split('-R-');
  const lot = state.lots.get(lotId);
  demand(lot, 'missing', '查不到该凭证所属原料批次', 404);
  const ordinal = Number(ordinalText);
  const receipt = lot.ledger?.[ordinal - 1];
  demand(receipt && receipt.receipt === key, 'missing', '查不到这份收检凭证', 404);
  return { lot, receipt, key };
}

function openDisputes(state, receiptKey) {
  return state.disputes.get(receiptKey)?.filter(item => item.status === 'open') ?? [];
}

export function latestEvidence(state, run) {
  const decisions = run.evidence ?? [];
  return decisions.length ? decisions[decisions.length - 1] : null;
}

export function receiptDisputeState(state, receiptKey) {
  const records = state.disputes.get(receiptKey);
  if (!records || records.length === 0) return { disputed: false, open: false };
  return { disputed: true, open: records.some(item => item.status === 'open') };
}

export function liveRunsUsing(state, lotId, receiptKey) {
  const hit = [];
  for (const run of state.runs.values()) {
    if (!['live', 'suspended'].includes(run.state)) continue;
    const basis = latestEvidence(state, run);
    if (basis && basis.checks.some(check => check.id === lotId && check.receipt === receiptKey)) hit.push(run);
  }
  return hit;
}

export function assertEvidenceClear(state, run) {
  const basis = latestEvidence(state, run);
  if (!basis) return;
  for (const check of basis.checks) {
    const blocked = openDisputes(state, check.receipt).length > 0;
    demand(!blocked, 'evidence_dispute', '当前处置依据的收检凭证仍在复查，不能恢复或印码',
      409, { receipt: check.receipt });
  }
}

export function disputeReceipt(state, input) {
  const { lot, receipt, key } = receiptOf(state, input.receipt);
  const at = time(input.at);
  demand(at >= receipt.at, 'chronology', '异议时间不能早于凭证的现场记录时间');
  const note = text(input.note, '异议说明', 160);
  demand(openDisputes(state, key).length === 0, 'dispute_open', '该凭证已有进行中的复查', 409);
  const impacted = liveRunsUsing(state, lot.id, key).map(run => run.id);
  return {
    type: 'disputed',
    body: { id: lot.id, receipt: key, at, note, impacted },
  };
}

export function recheckReceipt(state, input) {
  const { lot, receipt, key } = receiptOf(state, input.receipt);
  const open = openDisputes(state, key);
  demand(open.length > 0, 'dispute_state', '该凭证没有进行中的异议，无需复查', 409);
  const at = time(input.at);
  demand(at >= open[open.length - 1].at, 'chronology', '复查时间不能早于异议登记时间');
  const note = text(input.note, '复查结论', 160);
  const replacementKey = input.replacement ? receiptKey(input.replacement) : null;
  let replacement = null;
  if (replacementKey) {
    const [replacementLot] = replacementKey.split('-R-');
    demand(replacementLot === lot.id, 'receipt', '替代凭证必须来自同一原料批次');
    const row = lot.ledger.find(item => item.receipt === replacementKey);
    demand(row, 'missing', '查不到替代收检凭证', 404);
    demand(row.seq > receipt.seq, 'receipt', '替代凭证须晚于被异议凭证');
    demand(row.issues.length === 0, 'receipt', '替代凭证本身带有异常，不能作为有效证据');
    demand(openDisputes(state, replacementKey).length === 0, 'receipt', '替代凭证仍在复查中');
    replacement = row.receipt;
  }
  return {
    type: 'rechecked',
    body: { id: lot.id, receipt: key, at, note, replacement },
  };
}

export function receiptView(state, key) {
  const { lot, receipt } = receiptOf(state, key);
  const records = state.disputes.get(key) ?? [];
  const adoptions = [];
  for (const run of state.runs.values()) {
    (run.evidence ?? []).forEach((decision, index) => {
      const check = decision.checks.find(item => item.receipt === key);
      if (!check) return;
      const latest = index === run.evidence.length - 1;
      const dispute = receiptDisputeState(state, key);
      adoptions.push({
        run: run.id, label: run.label, tag: run.tag ?? null,
        decision: decision.kind, decisionAt: decision.at, note: decision.note,
        current: latest,
        challenged: latest && dispute.open,
        state: run.state, grams: check.grams,
      });
    });
  }
  return {
    receipt: { ...receipt, lot: lot.id, source: lot.source, township: lot.township, product: lot.product },
    disputes: records,
    adoptions,
    ledgerSize: lot.ledger.length,
    currentReceipt: lot.review?.receipt ?? null,
    lotState: lot.state,
  };
}
