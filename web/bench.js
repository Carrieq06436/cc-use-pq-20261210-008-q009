import { kilos, products } from '../plant/rules.js';
import { button, card, field, menu, message, node, number, plain, submitForm, title } from './dom.js';
import { apply, load } from './request.js';

function stockLine(lot) {
  const control = number('use-' + lot.id, 0, lot.remaining, 0);
  return field(lot.id + ' ' + lot.source + ' · 剩 ' + kilos(lot.remaining), control);
}

export async function show({ signal }) {
  const { lots } = await load('inventory', signal);
  const accepted = lots.filter(lot => lot.state === 'accepted' && lot.remaining);
  const byId = new Map(accepted.map(lot => [lot.id, lot]));
  const product = menu('product', Object.entries(products).map(([id, info]) => [id, info.name]));
  const sourceFields = node('div', { class: 'grid' });
  const label = plain('label', 48);
  const units = number('units', 1, 4000, 24);
  const kept = number('kept', 0, 500000, 1500);
  const loss = number('loss', 0, 100000, 500);
  const at = number('at', 0, 1439, 600);
  const figures = node('output', { class: 'message', 'aria-live': 'polite' });
  const notices = node('div', { 'aria-live': 'polite' });
  const save = button('登记分装', { type: 'submit' });
  const form = node('form', {},
    node('div', { class: 'grid' }, field('产品', product), field('批次名称', label), field('现场分钟', at),
      field('包装份数', units), field('副产留存量（克）', kept), field('过程损耗量（克）', loss)),
    node('h2', {}, '按原料批次称重（克）'), sourceFields, figures,
    node('div', { class: 'actions' }, save), notices);

  function inputs(values) {
    const selected = [];
    for (const [name, value] of values) {
      if (!name.startsWith('use-') || Number(value) <= 0) continue;
      const lot = byId.get(name.slice(4));
      selected.push({ id: lot.id, grams: Number(value), revision: lot.revision });
    }
    return selected;
  }

  function update() {
    const inGrams = inputs(new FormData(form)).reduce((sum, item) => sum + item.grams, 0);
    const net = Number(units.value) * products[product.value].packGrams;
    const out = net + Number(kept.value) + Number(loss.value);
    figures.textContent = '投入 ' + kilos(inGrams) + ' · 包装净重 ' + kilos(net) + ' · 差额 ' + kilos(inGrams - out);
  }

  function showSource() {
    const eligible = accepted.filter(lot => lot.product === product.value);
    sourceFields.replaceChildren(...eligible.map(stockLine));
    if (!eligible.length) sourceFields.append(message('该产品当前没有可用的已收检原料。'));
    save.disabled = !eligible.length;
    update();
  }

  product.addEventListener('change', showSource);
  form.addEventListener('input', update);
  showSource();

  submitForm(form, save, async values => {
    try {
      const result = await apply('pack', {
        label: values.get('label'), product: values.get('product'), at: Number(values.get('at')),
        units: Number(values.get('units')), kept: Number(values.get('kept')), loss: Number(values.get('loss')),
        inputs: inputs(values),
      });
      if (!signal.aborted) location.hash = 'run/' + result.entity;
    } catch (error) {
      if (!signal.aborted) notices.replaceChildren(message(error.message, true));
    }
  });

  return [title('记录加工', '原料用量、包装、副产和损耗要能对上台秤实数。'), card(form)];
}
