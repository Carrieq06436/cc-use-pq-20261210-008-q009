import { link, message, node } from './dom.js';

const routes = {
  inventory: () => import('./receiving.js'),
  floor: () => import('./floor.js'),
  pack: () => import('./bench.js'),
  run: () => import('./review-desk.js'),
  receipt: () => import('./receipt.js'),
  scan: () => import('./scan.js'),
};

const workspace = document.querySelector('#page');
const bar = document.querySelector('#bar');
let active;

function selected() {
  const scan = /^\/trace\/(XT-[0-9A-F]{12})$/.exec(location.pathname);
  if (scan) return ['scan', scan[1]];
  const receipt = /^\/receipt\/(L-\d{3}-R-\d{3})$/.exec(location.pathname);
  if (receipt) return ['receipt', receipt[1]];
  const [route, batch] = location.hash.slice(1).split('/');
  if (route === 'run' && /^P-[0-9a-f-]{36}$/.test(batch)) return [route, batch];
  if (route === 'receipt' && /^L-\d{3}-R-\d{3}$/.test(batch)) return [route, batch];
  if (['floor', 'pack', 'inventory'].includes(route)) return [route];
  return ['floor'];
}

function chrome(route) {
  const scan = route === 'scan';
  const brand = scan ? node('span', { class: 'brand' }, '土特产批次追溯台')
    : link('土特产批次追溯台', '/#floor', 'brand');
  const buttons = scan ? null : node('nav', { 'aria-label': '工位' },
    [['floor', '加工批次'], ['inventory', '原料收检'], ['pack', '记录加工']].map(([id, caption]) => {
      const control = link(caption, '#' + id);
      if (id === route || (id === 'floor' && route === 'run')) control.setAttribute('aria-current', 'page');
      return control;
    }));
  return node('header', {}, node('div', { class: 'top' }, brand, buttons));
}

async function open(moveFocus = false) {
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  const [route, key] = selected();
  bar.replaceChildren(chrome(route));
  workspace.setAttribute('aria-busy', 'true');
  workspace.replaceChildren(message('正在读取记录…'));
  try {
    const module = await routes[route]();
    if (signal.aborted) return;
    const contents = await module.show({ key, signal, refresh: () => open(true) });
    if (signal.aborted) return;
    workspace.replaceChildren(...contents);
    if (moveFocus) workspace.focus();
  } catch (error) {
    if (!signal.aborted) workspace.replaceChildren(message(error.message, true));
  } finally {
    if (!signal.aborted) workspace.setAttribute('aria-busy', 'false');
  }
}

window.addEventListener('hashchange', () => open(true));
open();
