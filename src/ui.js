// 小さなDOMヘルパ（文字列はすべて textContent で入れるのでHTMLエスケープ不要）
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

/** null/false を無視して子要素を追加 */
export function add(el, ...children) {
  append(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function icon(name) {
  const paths = {
    rank: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    input: 'M4 4h16v16H4zM8 8h3M13 8h3M8 12h3M13 12h3M8 16h8',
    chip: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v2M12 15v2M7 12h2M15 12h2',
    history: 'M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 3',
    menu: 'M4 6h16M4 12h16M4 18h16',
  };
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', paths[name] ?? '');
  svg.appendChild(p);
  return svg;
}

let toastTimer;
export function toast(msg, { error = false, ms = 2600 } = {}) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: 'toast' + (error ? ' error' : ''), role: 'status', 'aria-live': 'polite', dataset: { t: String(Date.now()) } }, msg);
  document.body.appendChild(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), ms);
}

export function toastError(e) {
  toast(e?.message || String(e), { error: true, ms: 4200 });
}

/** 下から出るシート。close() を返す */
export function sheet(build, { onClose } = {}) {
  const prevFocus = document.activeElement;
  const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'grabber' }));
  const backdrop = h('div', { class: 'sheet-backdrop' }, box);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
    prevFocus?.focus?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  append(box, [build(close)]);
  document.body.appendChild(backdrop);
  return close;
}

export function confirmSheet({ title, body, ok = 'OK', danger = false }) {
  return new Promise((resolve) => {
    let result = false;
    sheet((close) => h('div', null,
      h('h2', null, title),
      body ? h('p', { class: 'muted' }, body) : null,
      h('div', { class: 'row', style: { marginTop: '16px' } },
        h('button', { class: 'btn ghost grow', onclick: () => close() }, 'キャンセル'),
        h('button', { class: 'btn grow ' + (danger ? 'danger' : 'primary'), onclick: () => { result = true; close(); } }, ok),
      ),
    ), { onClose: () => resolve(result) });
  });
}

export function promptSheet({ title, label, value = '', type = 'text', ok = 'OK', hint }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { class: 'input', type, value, autocomplete: 'off' });
    sheet((close) => {
      const submit = (e) => { e?.preventDefault(); result = input.value; close(); };
      const f = h('form', { onsubmit: submit },
        h('h2', null, title),
        h('label', { class: 'field' }, h('span', null, label), input),
        hint ? h('p', { class: 'hint' }, hint) : null,
        h('div', { class: 'row', style: { marginTop: '16px' } },
          h('button', { type: 'button', class: 'btn ghost grow', onclick: () => close() }, 'キャンセル'),
          h('button', { type: 'submit', class: 'btn primary grow' }, ok),
        ),
      );
      setTimeout(() => input.focus(), 50);
      return f;
    }, { onClose: () => resolve(result) });
  });
}

export function signClass(v) {
  if (v > 0.0001) return 'plus';
  if (v < -0.0001) return 'minus';
  return '';
}

/** 全角英数→半角、カタカナ→ひらがな、小文字化（名前検索用） */
export function normalizeForSearch(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '');
}

export function matches(name, query) {
  const q = normalizeForSearch(query);
  return !q || normalizeForSearch(name).includes(q);
}

export function timeLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
