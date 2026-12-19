// Small UI kit: dialogs, PIN pad, action sheets, toasts.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}

let toastTimer;
export function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// Generic modal. buttons: [{label, value, primary, danger}]. Returns the clicked value (or null on dismiss).
export function modal({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], onOpen, dismissable = true }) {
  return new Promise((resolve) => {
    const back = h('div', { class: 'modal-back' });
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' });
    if (title) box.append(h('h2', {}, title));
    const content = h('div', { class: 'modal-body' });
    if (typeof body === 'string') content.innerHTML = body; else if (body) content.append(body);
    box.append(content);
    const row = h('div', { class: 'modal-actions' });
    const close = (v) => {
      if (back.contains(document.activeElement)) document.activeElement.blur(); // hide the on-screen keyboard with the dialog
      back.classList.remove('show'); setTimeout(() => back.remove(), 160); resolve(v);
    };
    for (const b of buttons) {
      row.append(h('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), onclick: () => close(typeof b.value === 'function' ? b.value(content) : b.value) }, b.label));
    }
    box.append(row);
    back.append(box);
    if (dismissable) back.addEventListener('pointerdown', (e) => { if (e.target === back) close(null); });
    document.body.append(back);
    requestAnimationFrame(() => back.classList.add('show'));
    content.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') { const p = buttons.find((b) => b.primary); if (p) { e.preventDefault(); close(typeof p.value === 'function' ? p.value(content) : p.value); } }
    });
    if (onOpen) onOpen(content, close);
  });
}

export async function prompt(title, value = '', placeholder = '') {
  const input = h('input', { class: 'field', value, placeholder, type: 'text' });
  return modal({
    title, body: input,
    buttons: [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, value: () => input.value.trim() }],
    onOpen: () => setTimeout(() => { if (input.isConnected && input.closest('.modal-back.show')) { input.focus(); input.select(); } }, 60),
  });
}

export const confirm = (title, text, okLabel = 'OK', danger = false) =>
  modal({ title, body: h('p', {}, text), buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: !danger, danger }] });

// PIN entry. check(pin) -> truthy on success (async allowed). Returns the result of check, or null.
export function pinPad({ title, subtitle = '', check, confirmTwice = false }) {
  return new Promise((resolve) => {
    const wrap = h('div', { class: 'pin' });
    const sub = h('p', { class: 'pin-sub' }, subtitle);
    const input = h('input', { class: 'field pin-field', type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: '••••', maxlength: '16' });
    const err = h('p', { class: 'pin-err' });
    wrap.append(sub, input, err);
    let first = null;
    const back = h('div', { class: 'modal-back' });
    // closing drops the focus first, so the on-screen keyboard goes away with the dialog
    const close = (v) => { input.blur(); back.classList.remove('show'); setTimeout(() => back.remove(), 160); resolve(v); };
    let busy = false;
    const submit = async () => {
      if (busy) return;
      const pin = input.value;
      if (!/^\d{4,16}$/.test(pin)) { err.textContent = 'Use 4 to 16 digits'; return; }
      if (confirmTwice && first === null) { first = pin; input.value = ''; sub.textContent = 'Enter the same PIN again'; err.textContent = ''; input.focus(); return; }
      if (confirmTwice && pin !== first) { first = null; input.value = ''; sub.textContent = subtitle; err.textContent = "PINs didn't match. Start again."; return; }
      busy = true;
      err.textContent = 'Checking…';
      const r = await check(pin);
      busy = false;
      if (r) close(r);
      else { err.textContent = 'Wrong PIN'; input.value = ''; input.focus(); }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      h('h2', {}, title), h('div', { class: 'modal-body' }, wrap),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => close(null) }, 'Cancel'),
        h('button', { class: 'btn primary pin-ok', onclick: submit }, 'OK')));
    back.append(box);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(null); });
    document.body.append(back);
    requestAnimationFrame(() => back.classList.add('show'));
    setTimeout(() => { if (back.classList.contains('show')) input.focus(); }, 60); // not if it already closed
  });
}

// Bottom action sheet. items: [{label, icon, value, danger, checked}] or '-' separators.
export function sheet(title, items) {
  return new Promise((resolve) => {
    const back = h('div', { class: 'sheet-back' });
    const box = h('div', { class: 'sheet' });
    if (title) box.append(h('div', { class: 'sheet-title' }, title));
    const close = (v) => { back.classList.remove('show'); setTimeout(() => back.remove(), 180); resolve(v); };
    for (const it of items) {
      if (it === '-') { box.append(h('div', { class: 'sheet-sep' })); continue; }
      box.append(h('button', { class: 'sheet-item' + (it.danger ? ' danger' : ''), onclick: () => close(it.value) },
        it.icon ? h('span', { class: 'ico', html: icon(it.icon) }) : null,
        h('span', { class: 'lbl' }, it.label),
        it.checked ? h('span', { class: 'chk', html: icon('check') }) : null));
    }
    back.append(box);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(null); });
    document.body.append(back);
    requestAnimationFrame(() => back.classList.add('show'));
  });
}

// Inline SVG icons (original line icons)
const P = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zm5.2 12.2L21 21',
  more: 'M12 5.5v.01M12 12v.01M12 18.5v.01',
  plus: 'M12 5v14M5 12h14',
  back: 'M15 5l-7 7 7 7',
  undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 0 1 0 12h-2',
  redo: 'M15 7l5 5-5 5M20 12H10a6 6 0 0 0 0 12h2',
  pen: 'M4 20l4-1 11-11-3-3L5 16l-1 4zM14 6l3 3',
  text: 'M5 6h14M12 6v13M9 19h6',
  pencil: 'M5 19l2-6 9-9 3 3-9 9-6 2zM7 13l4 4',
  marker: 'M7 21l3-3M9 15l6-10 4 2-5 10-5 3V15z',
  hl: 'M6 20h12M8 16l2-9h4l2 9H8zM10 7l1-3h2l1 3',
  eraser: 'M8 20h12M4 15l9-10 7 7-7 8H8l-4-5zM9 10l6 6',
  lasso: 'M12 4c5 0 8 2.5 8 5.5S16.5 15 12 15s-8-2.5-8-5.5S7 4 12 4zM7 14c-1 2 0 4 2 4s2 2 0 3',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  strike: 'M5 12h14M16 7c-1-2-7-3-8 0s8 3 8 6-6 4-9 1',
  h: 'M6 5v14M18 5v14M6 12h12',
  ul: 'M9 7h11M9 12h11M9 17h11M4.5 7v.01M4.5 12v.01M4.5 17v.01',
  ol: 'M10 7h10M10 12h10M10 17h10M4 6l1.5-1V9M4 14h2.5L4 17h2.5',
  checklist: 'M4 6.5l1.5 1.5L8 5M4 12.5L5.5 14 8 11M11 7h9M11 13h9M11 18h9',
  color: 'M12 4l6 9a6 6 0 1 1-12 0z',
  highlight: 'M4 20h16M6 16l7-11 4 3-7 11H6z',
  align: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5v.01',
  mic: 'M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3',
  folder: 'M3 7h7l2 2h9v10H3z',
  star: 'M12 4l2.4 5 5.6.6-4.2 3.8 1.2 5.6L12 16.2 7 19l1.2-5.6L4 9.6 9.6 9z',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
  unlock: 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v9H5z',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  restore: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4',
  pdf: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h1.5a1.5 1.5 0 0 1 0 3H9v-5M9 16v2',
  share: 'M12 15V4M8 8l4-4 4 4M5 12v8h14v-8',
  download: 'M12 4v11M8 11l4 4 4-4M5 20h14',
  paper: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4',
  settings: 'M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1',
  notes: 'M6 3h12v18H6zM9 8h6M9 12h6',
  check: 'M5 12l5 5 9-10',
  close: 'M6 6l12 12M18 6L6 18',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  list: 'M4 6h16M4 12h16M4 18h16',
  sort: 'M7 4v16M4 17l3 3 3-3M17 20V4M14 7l3-3 3 3',
  select: 'M5 12l4 4 10-10',
  move: 'M3 7h7l2 2h9v10H3zM12 12v4M10 14h4',
  info: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 11v5M12 8v.01',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  stop: 'M7 7h10v10H7z',
  zoom: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM16.2 16.2L21 21M8 11h6M11 8v6',
  backup: 'M12 3v10M8 9l4 4 4-4M4 15v5h16v-5',
  upload: 'M12 14V3M8 7l4-4 4 4M4 15v5h16v-5',
  touch: 'M9 11V5a2 2 0 0 1 4 0v6M13 10a2 2 0 0 1 4 0v4a6 6 0 0 1-12 0v-3a2 2 0 0 1 4 0',
  textbox: 'M4 5h16v14H4zM8 9h8M12 9v7',
  sticker: 'M5 4h10l4 4v12H5zM15 4v4h4M9 13.5a3 3 0 0 0 6 0M9.5 10v.01M14.5 10v.01',
  attach: 'M16 7l-7.5 7.5a2 2 0 0 0 2.8 2.8L19 9.6a4 4 0 0 0-5.7-5.7L5.6 11.6a6 6 0 0 0 8.5 8.5L20 14',
  fountain: 'M12 3l4 7-4 11-4-11zM12 10v4M8 10h8',
  brush: 'M14 4l6 6-8 8H6v-6zM4 20l2-2',
  shape: 'M4 20l7-12 7 12zM14 4h6v6h-6z',
  ai: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  globe: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  pin: 'M9 3h6l-1 6 3 3H7l3-3zM12 12v9',
};
export function icon(name, size = 22) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[name] || ''}"/></svg>`;
}

export const PALETTE = ['#1a1a1a', '#5f6368', '#ffffff', '#d93025', '#f29900', '#fbbc04', '#188038', '#0d6b61', '#1a73e8', '#3949ab', '#9334e6', '#c2185b', '#795548', '#00acc1'];
export const HL_PALETTE = ['#fff176', '#a5f2a0', '#9fe3ff', '#ffb3c7', '#ffcc80', '#d7b8ff'];
