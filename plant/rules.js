export const simulatedDay = '2028-09-16';

export const products = Object.freeze({
  pear: { name: '青桥梨干', kind: '青桥梨', packGrams: 250, coldMax: 80, lossPermille: 150, tolerance: 8 },
  plum: { name: '柳溪梅脯', kind: '柳溪梅', packGrams: 180, coldMax: 65, lossPermille: 180, tolerance: 6 },
});

export const stageNames = {
  pending: '待收检', accepted: '可加工', held: '暂停使用',
  prepared: '待成品复核', failed: '成品复核未通过', checked: '成品复核通过',
  live: '已放行', suspended: '暂停流通', withdrawn: '已撤回',
};

export const events = {
  intake: '到货入账',
  reviewed: '原料收检',
  packed: '加工分装',
  tested: '成品复核',
  issued: '生成查询码',
  resumed: '复核恢复',
  withdrawn: '撤回放行',
  objection: '凭证异议',
  recheck_started: '发起复查',
  review_closed: '复查办结',
};

export const caseStatusNames = {
  filed: '已提交异议',
  checking: '复查中',
  closed: '复查已办结',
};

export function clock(minute) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

export function kilos(grams) {
  return (grams / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 }) + ' kg';
}

export function temperature(tenths) {
  return (tenths / 10).toFixed(1) + ' ℃';
}
