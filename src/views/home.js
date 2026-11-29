import { h, add, toastError } from '../ui.js';
import { api, isDemo } from '../api.js';
import { sessions } from '../store.js';
import { go } from '../nav.js';
import { rulesForm } from './rules-form.js';
import { tileSvg } from '../tiles.js';

export function HomeView(root) {
  const recent = sessions.list().filter((s) => s.code);
  add(root, 
    h('section', { class: 'hero' },
      h('div', { class: 'tile-row', 'aria-hidden': 'true' }, tileSvg('back'), tileSvg('pin5'), tileSvg('pin5red'), tileSvg('back')),
      h('h1', null, '麻雀大会スコア'),
      h('p', null, '半荘ごとの素点を入れるだけで、全員の順位とポイントがその場で更新されます。'),
    ),
    isDemo ? h('div', { class: 'section small' },
      h('strong', null, 'お試しモードで動いています'),
      h('p', { class: 'muted' }, 'データはこの端末の中だけに保存され、ほかの人とは共有されません。')) : null,
    recent.length ? h('div', null,
      h('h2', null, '最近開いた大会'),
      recent.map((s) => h('a', { class: 'tour-link', href: `#/t/${s.id}/rank` },
        h('div', { class: 'grow' },
          h('strong', null, s.name ?? s.id),
          h('span', { class: 'muted small' }, [s.heldOn?.replaceAll('-', '/'), s.adminPass ? '主催者' : null].filter(Boolean).join('　'))),
        h('span', { class: 'muted', 'aria-hidden': 'true' }, '›')))) : null,
    h('div', { class: 'stack', style: { marginTop: '24px' } },
      h('a', { class: 'btn primary block', href: '#/new' }, '大会を作成する'),
      h('a', { class: 'btn block', href: '#/join' }, '招待URL・大会IDで参加する'),
    ),
    h('p', { class: 'hint', style: { marginTop: '18px' } }, '参加者の方は、主催者から届いた招待URLを開くだけで参加できます。'),
  );
  return {};
}

function randomCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function CreateView(root) {
  const today = new Date();
  const iso = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const name = h('input', { class: 'input', placeholder: '例：第5回 月例麻雀大会', maxlength: 100, required: true });
  const date = h('input', { class: 'input', type: 'date', value: iso });
  const rules = rulesForm();
  const admin = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 8, placeholder: '8文字以上' });
  const showAdmin = h('input', { type: 'checkbox', onchange: () => { admin.type = showAdmin.checked ? 'text' : 'password'; } });
  const code = h('input', { class: 'input', value: randomCode(), autocomplete: 'off' });
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, '大会を作成する');

  async function submit(e) {
    e.preventDefault();
    try {
      const r = rules.value();
      if (!name.value.trim()) throw new Error('大会名を入力してください');
      if (admin.value.length < 8) throw new Error('主催者パスフレーズは8文字以上にしてください');
      btn.disabled = true;
      const id = await api.createTournament({ name: name.value, heldOn: date.value, rules: r, adminPass: admin.value, code: code.value.trim() });
      sessions.set(id, { code: code.value.trim(), adminPass: admin.value });
      go(`/t/${id}/setup`, { replace: true });
    } catch (err) {
      toastError(err);
      btn.disabled = false;
    }
  }

  add(root, h('form', { onsubmit: submit },
    h('div', { class: 'section stack' },
      h('label', { class: 'field' }, h('span', null, '大会名'), name),
      h('label', { class: 'field' }, h('span', null, '開催日'), date),
    ),
    h('h2', null, 'ルール'),
    h('div', { class: 'section' }, rules.el),
    h('h2', null, '合言葉'),
    h('div', { class: 'section stack' },
      h('label', { class: 'field' }, h('span', null, '主催者パスフレーズ'), admin),
      h('label', { class: 'toggle' }, showAdmin, '表示する'),
      h('p', { class: 'hint' }, '対局結果の修正・削除や名簿の削除に使います。8文字以上で、誕生日や単語そのままは避けてください。参加者には教えないでください。忘れると再設定できません。'),
      h('label', { class: 'field' }, h('span', null, '参加者用の合言葉'), code),
      h('p', { class: 'hint' }, '招待URLに含まれるので、参加者が入力する必要はほとんどありません。'),
    ),
    btn,
  ));
  name.focus();
  return {};
}

/** 招待URLの貼り付け、または大会ID＋合言葉で参加 */
export function JoinView(root, { tid, error, gone } = {}) {
  if (gone) {
    // 大会が削除された：合言葉を入れても開けないので案内だけ
    add(root, h('div', { class: 'empty' },
      h('p', { style: { fontSize: '19px', fontWeight: 700, color: 'var(--ink)' } }, error || 'この大会は見つかりません'),
      h('p', null, '大会が削除されたか、URLが間違っています。'),
      h('a', { class: 'btn primary', href: '#/' }, 'トップへ')));
    sessions.remove(tid);
    return {};
  }
  const idIn = h('input', { class: 'input', placeholder: '招待URL、または大会ID', value: tid ?? '', autocomplete: 'off' });
  const codeIn = h('input', { class: 'input', placeholder: '合言葉', autocomplete: 'off', inputmode: 'text' });
  const err = h('p', { class: 'error-text' }, error ?? '');

  function submit(e) {
    e.preventDefault();
    let id = idIn.value.trim();
    let code = codeIn.value.trim();
    const m = id.match(/#\/t\/([a-z0-9]+)(?:\/[a-z]*)?(?:\?(.*))?/i);
    if (m) {
      id = m[1];
      const k = new URLSearchParams(m[2] ?? '').get('k');
      if (k && !code) code = k;
    }
    if (!id) { err.textContent = '大会IDを入力してください'; return; }
    if (!code) { err.textContent = '合言葉を入力してください'; return; }
    sessions.set(id, { code });
    go(`/t/${id}`);
  }

  add(root, h('form', { class: 'section stack', onsubmit: submit, style: { marginTop: '16px' } },
    tid ? h('p', null, '主催者から聞いた合言葉を入力してください。') : h('p', null, '主催者から届いた招待URLを貼り付けるか、大会IDと合言葉を入力してください。'),
    tid ? null : h('label', { class: 'field' }, h('span', null, '招待URL・大会ID'), idIn),
    h('label', { class: 'field' }, h('span', null, '合言葉'), codeIn),
    err,
    h('button', { class: 'btn primary block', type: 'submit' }, '参加する'),
  ));
  (tid ? codeIn : idIn).focus();
  return {};
}
