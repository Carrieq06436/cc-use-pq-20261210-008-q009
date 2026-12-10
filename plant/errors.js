export class PlantError extends Error {
  constructor(code, message, status, context) {
    super(message);
    this.code = code;
    this.status = status;
    this.context = context;
  }
}

export function demand(condition, code, message, status = 400, context = undefined) {
  if (!condition) throw new PlantError(code, message, status, context);
}

export function integer(value, label, low, high) {
  demand(Number.isSafeInteger(value) && value >= low && value <= high,
    'range', label + '应为 ' + low + ' 到 ' + high + ' 的整数');
  return value;
}

export function text(value, label, max = 120) {
  demand(typeof value === 'string' && value.trim() && value.trim().length <= max
    && !/[\u0000-\u001f\u007f]/.test(value), 'text', label + '应为 1 到 ' + max + ' 个可见字符');
  return value.trim();
}

export function optionalText(value, label, max = 40) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return null;
  return text(value, label, max);
}

export function credentialKey(lotId, seq) {
  return lotId + '#' + seq;
}

export function key(value) {
  demand(typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value), 'key', '编号格式无效');
  return value;
}

export function time(value) {
  return integer(value, '现场分钟', 0, 1439);
}

export function current(item, expected) {
  demand(item.revision === expected, 'revision', '该项已有新记录，请刷新后再办理', 409,
    { revision: item.revision });
}

export function find(collection, value) {
  const id = key(value);
  const item = collection.get(id);
  demand(item, 'missing', '查不到编号 ' + id, 404);
  return item;
}
