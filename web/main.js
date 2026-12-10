import { link, message, node } from './dom.js';

const routes = {
  inventory: () => import('./receiving.js'),
  floor: () => import('./floor.js'),
  pack: () => import('./bench.js'),
  run: () => import('./review-desk.js'),
  scan: () => import('./scan.js'),
  record: () => import('./record.js'),
  reviews: () => import('./review.js'),
  review: () => import('./review.js'),
};

const workspace = document.querySelector('#page');
const bar = document.querySelector('#bar');
let active;

function selected() {
  const scan = /^\/trace\/(XT-[0-9A-F]{12})$/.exec(location.pathname);
  if (scan) return ['scan', scan[1]];
  const parts = location.hash.slice(1).split('/');
  const [route, first, second] = parts;
  if (route === 'run' && /^P-[0-9a-f-]{36}$/.test(first)) return [route, first];
  if (route === 'record' && /^L-[0-9A-Za-z]{1,24}$/.test(first) && /^\d{1,7}$/.test(second)) {
    return [route, first + '/' + second];
  }
  if (route === 'review' && /^R-[0-9a-f-]{36}$/.test(first)) return [route, first];
  if (['floor', 'pack', 'inventory', 'reviews'].includes(route)) return [route];
  return ['floor'];
}

function chrome(route) {
  const scan = route === 'scan';
  const brand = scan ? node('span', { class: 'brand' }, '土特产批次追溯台')
    : link('土特产批次追溯台', '/#floor', 'brand');
  const buttons = scan ? null : node('nav', { 'aria-label': '工位' },
    [['floor', '加工批次'], ['inventory', '原料收检'], ['pack', '记录加工'], ['reviews', '凭证复查']].map(([id, caption]) => {
      const control = link(caption, '#' + id);
      const current = id === route
        || (id === 'floor' && route === 'run')
        || (id === 'reviews' && route === 'review');
      if (current) control.setAttribute('aria-current', 'page');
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
