// Rich text layer: contenteditable with formatting, checklists, embedded images / audio / PDF pages.
const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'BR', 'P', 'DIV', 'SPAN', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'FONT', 'FIGURE', 'IMG', 'AUDIO', 'A', 'SUB', 'SUP', 'HR']);
const KEEP_ATTR = new Set(['class', 'data-blob', 'data-checked', 'data-dur', 'contenteditable', 'size', 'color', 'href', 'controls', 'preload', 'alt']);
const KEEP_STYLE = ['color', 'background-color', 'text-decoration', 'text-decoration-line', 'font-weight', 'font-style', 'text-align', 'width'];

export function sanitize(html, { paste = false } = {}) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walk = (node) => {
    for (const el of [...node.children]) {
      if (!ALLOWED.has(el.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TEMPLATE', 'SVG', 'MATH', 'TITLE'].includes(el.tagName)) { el.remove(); continue; }
        walk(el);
        el.replaceWith(...el.childNodes);
        continue;
      }
      if (paste && (el.tagName === 'IMG' || el.tagName === 'AUDIO' || el.tagName === 'FIGURE')) { el.remove(); continue; }
      for (const a of [...el.attributes]) {
        const n = a.name.toLowerCase();
        if (n === 'style') {
          const keep = [];
          for (const prop of KEEP_STYLE) { const v = el.style.getPropertyValue(prop); if (v && !(paste && prop === 'width')) keep.push(`${prop}:${v}`); }
          if (keep.length) el.setAttribute('style', keep.join(';')); else el.removeAttribute('style');
        } else if (!KEEP_ATTR.has(n) || (paste && n !== 'href')) el.removeAttribute(a.name);
        else if (n === 'href' && !/^(https?:|mailto:)/i.test(a.value.trim())) el.removeAttribute(a.name);
      }
      walk(el);
    }
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

export class TextEditor {
  constructor(el, { onChange, onFigureTap }) {
    this.el = el;
    this.onChange = onChange;
    this.onFigureTap = onFigureTap;
    this.range = null;
    this.urls = [];
    el.contentEditable = 'true';
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (_) {}
    document.addEventListener('selectionchange', () => {
      const s = getSelection();
      if (s.rangeCount && el.contains(s.anchorNode)) { this.range = s.getRangeAt(0).cloneRange(); this.onSelChange && this.onSelChange(); }
    });
    el.addEventListener('input', () => this.onChange());
    el.addEventListener('click', (e) => this.click(e));
    // tapping a checkbox shouldn't move the caret or pop up the keyboard
    el.addEventListener('mousedown', (e) => { if (this.onBox(e)) e.preventDefault(); });
    el.addEventListener('touchstart', (e) => { const t = e.touches[0]; if (t && this.onBox({ target: e.target, clientX: t.clientX })) e.preventDefault(); }, { passive: false });
    el.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'insertParagraph') setTimeout(() => this.fixNewItem(), 0);
    });
    el.addEventListener('paste', (e) => this.paste(e));
  }

  setEditable(on) { this.el.contentEditable = on ? 'true' : 'false'; }
  focus() { this.el.focus({ preventScroll: true }); this.restore(); }
  restore() {
    if (!this.range) { this.placeCaretEnd(); return; }
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(this.range);
  }
  placeCaretEnd() {
    const r = document.createRange();
    r.selectNodeContents(this.el);
    r.collapse(false);
    const s = getSelection();
    s.removeAllRanges(); s.addRange(r);
    this.range = r.cloneRange();
  }
  // the editable currently being typed in: the note body, or a text box floating over the page
  root() {
    const a = document.activeElement;
    return a && a.classList && a.classList.contains('box-body') && a.isContentEditable ? a : this.el;
  }
  ensureFocus() {
    if (this.root() !== this.el) return; // typing in a text box: keep its focus and selection
    if (document.activeElement !== this.el) { this.el.focus({ preventScroll: true }); this.restore(); }
  }
  exec(cmd, val = null) {
    this.ensureFocus();
    const css = !['fontSize'].includes(cmd);
    document.execCommand('styleWithCSS', false, css);
    document.execCommand(cmd, false, val);
    this.onChange();
  }
  block() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    let n = s.anchorNode;
    const root = this.root();
    while (n && n !== root) { if (n.nodeType === 1 && /^(P|DIV|H1|H2|H3|LI|BLOCKQUOTE)$/.test(n.tagName)) return n; n = n.parentNode; }
    return null;
  }
  closest(sel) {
    const s = getSelection();
    if (!s.rangeCount) return null;
    let n = s.anchorNode;
    if (n && n.nodeType !== 1) n = n.parentNode;
    const r = n && n.closest(sel);
    return r && this.root().contains(r) ? r : null;
  }
  heading() {
    this.ensureFocus();
    const b = this.block();
    document.execCommand('formatBlock', false, b && b.tagName === 'H2' ? 'p' : 'h2');
    this.onChange();
  }
  list(kind) { // 'ul' | 'ol' | 'check'
    this.ensureFocus();
    const ul = this.closest('ul,ol');
    if (kind === 'check') {
      if (ul && ul.tagName === 'UL' && ul.classList.contains('checklist')) document.execCommand('insertUnorderedList');
      else if (ul && ul.tagName === 'UL') ul.classList.add('checklist');
      else {
        if (ul) document.execCommand('insertOrderedList');
        document.execCommand('insertUnorderedList');
        const n = this.closest('ul');
        if (n) n.classList.add('checklist');
      }
    } else if (kind === 'ul') {
      if (ul && ul.classList.contains('checklist')) ul.classList.remove('checklist');
      else document.execCommand('insertUnorderedList');
    } else document.execCommand('insertOrderedList');
    this.onChange();
  }
  fixNewItem(root = this.el) {
    // a fresh (empty) checklist item never starts ticked, wherever Enter was pressed
    let changed = false;
    root.querySelectorAll('ul.checklist > li[data-checked]').forEach((li) => {
      if (li.textContent.trim() === '' && !li.querySelector('img,figure,.audio')) { delete li.dataset.checked; changed = true; }
    });
    if (changed) this.onChange();
  }
  onBox(e, root = this.el) {
    const li = e.target.closest && e.target.closest('ul.checklist > li');
    if (!li || !root.contains(li)) return null;
    const r = li.getBoundingClientRect();
    const em = parseFloat(getComputedStyle(li).fontSize);
    return e.clientX - r.left < em * 1.7 ? li : null;
  }
  click(e) {
    const fig = e.target.closest('figure, .audio');
    if (fig && this.el.contains(fig)) { this.onFigureTap && this.onFigureTap(fig, e); return; }
    const li = this.onBox(e);
    if (li) {
      e.preventDefault();
      if (li.dataset.checked) delete li.dataset.checked; else li.dataset.checked = '1';
      this.onChange();
    }
  }
  // Insert a block (image, recording) — outside any list, on its own line.
  insertBlock(html) {
    this.ensureFocus();
    const list = this.closest('ul,ol');
    if (list) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      list.after(p);
      const r = document.createRange();
      r.setStart(p, 0); r.collapse(true);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }
    document.execCommand('insertHTML', false, html);
    this.onChange();
  }
  insertHTML(html) {
    this.ensureFocus();
    document.execCommand('insertHTML', false, html);
    this.onChange();
  }
  paste(e) {
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [...(cd.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length && this.onPasteImage) { e.preventDefault(); files.forEach((f) => this.onPasteImage(f)); return; }
    const html = cd.getData('text/html'), text = cd.getData('text/plain');
    // Chromium's own paste slows down sharply with many paragraphs (minutes for a few thousand lines into an
    // empty paragraph), so big pastes are put in directly. Small ones keep the browser's paste and undo.
    const big = (html || text).length > 20000 || (text.match(/\n/g) || []).length > 300;
    if (big) {
      const frag = html ? sanitize(html, { paste: true }) : text.replace(/\r\n?/g, '\n').split('\n').map((l) => (l ? `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>` : '<p><br></p>')).join('');
      if (this.insertBlocks(frag)) { e.preventDefault(); this.onChange(); return; }
    }
    if (html) { e.preventDefault(); document.execCommand('insertHTML', false, sanitize(html, { paste: true })); this.onChange(); }
  }
  // Insert block HTML at the caret in linear time: splits the paragraph at the caret, or replaces it if empty.
  insertBlocks(html) {
    const s = getSelection();
    if (!s.rangeCount) return false;
    const r = s.getRangeAt(0);
    if (!this.el.contains(r.commonAncestorContainer)) return false;
    r.deleteContents();
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const frag = tpl.content;
    if (![...frag.childNodes].some((n) => n.nodeType === 1 && /^(P|DIV|H\d|UL|OL|LI|BLOCKQUOTE|PRE|TABLE)$/.test(n.tagName))) {
      const p = document.createElement('p'); p.append(frag); frag.append(p); // inline-only HTML still lands in a paragraph
    }
    const last = frag.lastChild;
    let block = r.startContainer;
    while (block && block.parentNode !== this.el) block = block.parentNode;
    if (!block || block === this.el) {
      const ref = this.el.childNodes[r.startOffset] || null;
      this.el.insertBefore(frag, ref);
    } else {
      const tail = document.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(block, block.childNodes.length);
      const rest = tail.extractContents();
      const after = block.cloneNode(false);
      after.append(rest);
      block.after(frag);
      if (after.textContent || after.querySelector('img,audio,figure')) last.after(after);
      if (!block.textContent && !block.querySelector('img,audio,figure')) block.remove();
    }
    const c = document.createRange();
    c.selectNodeContents(last); c.collapse(false);
    s.removeAllRanges(); s.addRange(c);
    this.range = c.cloneRange();
    return true;
  }

  // ----- load / save -----
  async load(html, resolve) {
    this.revoke();
    this.el.innerHTML = sanitize(html || '');
    this.range = null;
    await this.hydrate(resolve);
  }
  async hydrate(resolve, root = this.el) {
    const jobs = [...root.querySelectorAll('[data-blob]')].map(async (box) => {
      const media = box.querySelector('img, audio');
      if (!media || media.getAttribute('src')) return;
      try {
        const url = await resolve(box.dataset.blob);
        if (url) { media.src = url; this.urls.push(url); }
      } catch (e) { box.classList.add('missing'); }
    });
    await Promise.all(jobs);
  }
  revoke() { this.urls.forEach((u) => URL.revokeObjectURL(u)); this.urls = []; }
  serialize() {
    const c = this.el.cloneNode(true);
    c.querySelectorAll('[data-blob] img, [data-blob] audio').forEach((m) => m.removeAttribute('src'));
    c.querySelectorAll('.selected').forEach((m) => m.classList.remove('selected'));
    return c.innerHTML;
  }
  blobIds() { return [...this.el.querySelectorAll('[data-blob]')].map((b) => b.dataset.blob); }
  text() {
    const c = this.el.cloneNode(true);
    c.querySelectorAll('ol').forEach((ol) => [...ol.children].forEach((li, i) => li.prepend(`${i + 1}. `)));
    c.querySelectorAll('ul').forEach((ul) => [...ul.children].forEach((li) => li.prepend(ul.classList.contains('checklist') ? (li.dataset.checked ? '☑ ' : '☐ ') : '• ')));
    c.querySelectorAll('.audio').forEach((a) => a.replaceChildren('[Voice recording]'));
    c.querySelectorAll('figure.img').forEach((f) => f.replaceChildren('[Image]'));
    c.querySelectorAll('li,p,div,h1,h2,h3,br,figure').forEach((n) => n.append('\n'));
    return c.textContent.replace(/\n{3,}/g, '\n\n').trim();
  }
}
