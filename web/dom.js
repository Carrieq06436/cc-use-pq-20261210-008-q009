import { stageNames } from '../plant/rules.js';

export function node(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [label, setting] of Object.entries(attrs)) {
    if (setting !== null && setting !== undefined && setting !== false) {
      element.setAttribute(label, setting === true ? '' : setting);
    }
  }
  for (const child of children.flat()) if (child != null && child !== false) element.append(child);
  return element;
}

export function title(titleText, description, side) {
  return node('div', { class: 'section-title' },
    node('div', {}, node('h1', {}, titleText), description && node('p', { class: 'muted' }, description)), side);
}

export const card = (...children) => node('section', { class: 'card' }, children);

export function flag(state) {
  return node('span', { class: 'badge', 'data-state': state }, stageNames[state]);
}

export function message(text, problem) {
  return node('p', { class: 'message' + (problem ? ' problem' : ''), role: problem ? 'alert' : 'status' }, text);
}

export const button = (text, attrs) => node('button', { type: 'button', ...attrs }, text);
export const link = (text, href, classes) => node('a', { href, class: classes }, text);
let labelSequence = 0;

export function field(text, input) {
  const id = 'field-caption-' + ++labelSequence;
  input.setAttribute('aria-labelledby', id);
  return node('label', {}, node('span', { id }, text), input);
}
export const number = (name, min, max, value) => node('input', { type: 'number', name, required: true, min, max, value });
export const plain = (name, maxlength) => node('input', { name, required: true, maxlength });

export function menu(name, values, selected = '') {
  const control = node('select', { name });
  for (const [value, label] of values) control.append(node('option', { value }, label));
  if (selected) control.value = selected;
  return control;
}

export function table(caption, columns, contents) {
  return node('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': caption },
    node('table', {}, node('caption', {}, caption),
      node('thead', {}, node('tr', {}, columns.map(column => node('th', { scope: 'col' }, column)))),
      node('tbody', {}, contents.map(row => node('tr', {}, row.map(value => node('td', {}, value ?? '—')))))));
}

export function submitForm(form, control, submit) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (control.disabled) return;
    control.disabled = true;
    try {
      await submit(new FormData(form));
    } finally {
      control.disabled = false;
    }
  });
}
