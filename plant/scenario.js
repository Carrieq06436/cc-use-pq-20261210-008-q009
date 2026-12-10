import { createHash } from 'node:crypto';
import { initialIntake } from './intake.js';

// 演练场景：一张账本不到十条的目标批次页，与单一原料超过两百条的收检账本对照。
// 事件按数组顺序写入，seq 从 1 开始；下面的 REF 与插入位置严格对应。
export const TARGET_RUN_ID = 'P-11111111-1111-4111-8111-111111111111';
export const LONG_LOT = 'L-901';
export const TARGET_CODE = 'XT-A1B2C3D4E5F6';

export const REF = Object.freeze({
  longLotIntake: 8,
  // 同一分钟 520 的两次收检：先到的相邻凭证未被采用，后一份是原印码实际依据。
  adjacentTwinSeq: 89,
  designatedCredentialSeq: 90,
  packedSeq: 91,
  testedSeq: 92,
  issuedSeq: 93,
  abnormalSeq: 94,
  restoreCredentialSeq: 95,
  resumedSeq: 96,
  laterNormalSeq: 97,
  lastSeq: 222,
  reviewCountForLongLot: 210,
});

function receiptBody(seq, overrides) {
  return {
    id: LONG_LOT, at: 500, measured: 60, sealed: true, sealNo: null,
    note: LONG_LOT + ' 收检凭证 #' + seq, issues: [], ...overrides,
  };
}

function signingCheck(seq, body) {
  return { id: LONG_LOT, review: body, reviewSeq: seq };
}

export function reviewScenarioSeed() {
  const events = [...initialIntake()];
  let seq = events.length; // 初始 7 条到货入账占 seq 1..7
  const add = (type, body) => {
    seq += 1;
    events.push({ type, body });
    return seq;
  };

  add('intake', {
    id: LONG_LOT, product: 'pear', source: '长青一组', township: '青桥',
    grams: 60000, at: 400,
  });

  // 80 条例行收检（440..519 分钟），把长账本铺到两百条以上。
  for (let i = 0; i < 80; i += 1) {
    const n = String(i + 1).padStart(3, '0');
    add('reviewed', receiptBody(seq + 1, {
      at: 440 + i, measured: 58 + (i % 5), sealNo: 'SF-W' + n,
      note: '长青一组 ' + LONG_LOT + ' 例行收检凭证 W' + n,
    }));
  }

  // 同一分钟 520 的第一次收检：时间相邻，但没有被目标批次采用。
  const adjacentBody = receiptBody(REF.adjacentTwinSeq, {
    at: 520, measured: 60, sealNo: 'SF-7302',
    note: '长青一组 ' + LONG_LOT + ' 同日第一次收检凭证（封签 SF-7302）',
  });
  const adjacentSeq = add('reviewed', adjacentBody);

  // 同一分钟 520 的第二次收检：原印码实际采用的指定凭证（封签号码被指有误）。
  const designatedBody = receiptBody(REF.designatedCredentialSeq, {
    at: 520, measured: 61, sealNo: 'SF-7301',
    note: '长青一组 ' + LONG_LOT + ' 同日第二次收检凭证（封签 SF-7301）',
  });
  const designatedSeq = add('reviewed', designatedBody);

  const packedBody = {
    id: TARGET_RUN_ID, product: 'pear', inputs: [
      { id: LONG_LOT, grams: 8000, source: '长青一组', township: '青桥' },
    ],
    checks: [signingCheck(designatedSeq, designatedBody)],
    at: 525, label: '长青封签核对试装批次', units: 24, net: 6000, kept: 1500, loss: 500, total: 8000,
  };
  const packedSeq = add('packed', packedBody);

  const testedBody = {
    id: TARGET_RUN_ID, at: 610, sample: 250, inspected: 3, packGood: true,
    note: '分装台抽样记录：单包 250 克、封装完好', issues: [],
  };
  const testedSeq = add('tested', testedBody);

  const facts = {
    production: TARGET_RUN_ID, product: 'pear', units: 24, weight: 6000,
    issuedAt: 620, packedAt: 525,
    origins: [{ id: LONG_LOT, source: '长青一组', township: '青桥', grams: 8000, receivedCheckAt: 520 }],
    testedAt: 610,
  };
  const digest = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
  const issuedBody = {
    id: TARGET_RUN_ID, code: TARGET_CODE, at: 620,
    note: '区域品牌放行记录：原印码采用 520 同日第二次收检凭证 SF-7301',
    facts, digest,
    checks: [signingCheck(designatedSeq, designatedBody)],
  };
  const issuedSeq = add('issued', issuedBody);

  // 一次异常补检触发暂停。
  const abnormalBody = receiptBody(REF.abnormalSeq, {
    at: 645, measured: 96, sealed: false, sealNo: 'SF-7301',
    note: '长青一组补检发现温度异常且运输封签异常',
    issues: ['运输封签异常', '高于该类原料的模拟收货上限'],
    impacted: [TARGET_RUN_ID],
  });
  const abnormalSeq = add('reviewed', abnormalBody);

  // 独立的合格新凭证：后来的恢复实际采用其他证据。
  const restoreBody = receiptBody(REF.restoreCredentialSeq, {
    at: 670, measured: 59, sealNo: 'SF-9001',
    note: '长青一组复检合格新凭证 SF-9001（独立恢复采用）',
  });
  const restoreSeq = add('reviewed', restoreBody);

  const resumedBody = {
    id: TARGET_RUN_ID, at: 680,
    note: '实物核查同意恢复流通，本次恢复采用 670 复检合格凭证 SF-9001',
    checks: [signingCheck(restoreSeq, restoreBody)],
  };
  const resumedSeq = add('resumed', resumedBody);

  // 恢复之后的一条正常补检；复查经办人仍要能沿案定位原始异议记录与采用办理。
  const laterBody = receiptBody(REF.laterNormalSeq, {
    at: 700, measured: 60, sealNo: 'SF-9002',
    note: '恢复后一条正常补检凭证 SF-9002',
  });
  const laterSeq = add('reviewed', laterBody);

  // 再铺 125 条长历史（701..825），使单一原料账本达到 210 条。
  for (let i = 0; i < 125; i += 1) {
    const n = String(i + 1).padStart(3, '0');
    add('reviewed', receiptBody(seq + 1, {
      at: 701 + i, measured: 59 + (i % 4), sealNo: 'SF-B' + n,
      note: '长青一组 ' + LONG_LOT + ' 长历史例行凭证 B' + n,
    }));
  }

  // 自检：关键序号与导出常量一致。
  if ([adjacentSeq, designatedSeq, packedSeq, testedSeq, issuedSeq, abnormalSeq,
    restoreSeq, resumedSeq, laterSeq].some((value, index) => value !== [
      REF.adjacentTwinSeq, REF.designatedCredentialSeq, REF.packedSeq, REF.testedSeq,
      REF.issuedSeq, REF.abnormalSeq, REF.restoreCredentialSeq, REF.resumedSeq, REF.laterNormalSeq,
    ][index])) {
    throw new Error('场景序号与 REF 不一致');
  }
  if (seq !== REF.lastSeq) throw new Error('场景末序号应为 ' + REF.lastSeq + '，实际 ' + seq);
  const lotReviews = events.filter(e => e.type === 'reviewed' && e.body.id === LONG_LOT).length;
  if (lotReviews !== REF.reviewCountForLongLot) {
    throw new Error('长账本记录数应为 ' + REF.reviewCountForLongLot + '，实际 ' + lotReviews);
  }
  return events;
}
