// チップ一括入力（大会終了時に全員分）
import { h, add, mount, matches, toast, toastError, confirmSheet } from '../ui.js';
import { api } from '../api.js';
import { ensureAdmin } from '../nav.js';
import { fmtPt } from '../calc.js';

export function ChipsView(root, lv) {
  const pending = new Map(); // playerId -> { neg, digits }
  let filter = 'all';
  let saving = false;
  let deferred = false;

  const q = h('input', { class: 'input', type: 'search', placeholder: '名前で絞り込み', autocomplete: 'off' });
  const totalBox = h('div');
  const filterBox = h('div', { class: 'chips', style: { marginTop: '8px' } });
  const listBox = h('div', { class: 'chip-list' });
  const saveBtn = h('button', { class: 'btn primary block', onclick: save });
  const help = h('p', { class: 'hint' });

  add(root, 
    h('div', { class: 'chip-head' }, totalBox, h('div', { class: 'search', style: { marginTop: '8px' } }, q), filterBox),
    help,
    listBox,
    h('div', { class: 'savebar' }, saveBtn),
    h('div', { style: { height: '72px' } }),
  );
  q.addEventListener('input', renderList);

  const chipMap = () => new Map(lv.state.chips.map((c) => [c.player_id, c.count]));
  const pv = (p) => (p.digits === '' ? null : (p.neg ? -1 : 1) * Number(p.digits));

  function renderTotal() {
    const reg = chipMap();
    let total = 0;
    for (const pl of lv.state.players) {
      const p = pending.get(pl.id);
      const v = p && pv(p) !== null ? pv(p) : reg.get(pl.id);
      if (v !== undefined && v !== null) total += v;
    }
    const done = lv.state.players.filter((pl) => reg.has(pl.id)).length;
    const nPending = [...pending.values()].filter((p) => pv(p) !== null).length;
    mount(totalBox, h('div', { class: 'chip-total ' + (total === 0 ? 'ok' : 'ng') },
      h('div', null,
        h('div', { class: 'lbl' }, '全員のチップ合計（0になるはず）'),
        h('div', { class: 'num ' + (total === 0 ? '' : 'minus') }, (total > 0 ? '+' : '') + total + '枚')),
      h('div', { style: { textAlign: 'right' } },
        h('div', { class: 'lbl' }, '登録済み'),
        h('div', { class: 'num', style: { fontSize: '20px' } }, `${done}/${lv.state.players.length}`))));
    saveBtn.textContent = nPending ? `${nPending}名分を登録する` : '枚数を入力してください';
    saveBtn.disabled = !nPending || saving;
    help.textContent = lv.isAdmin
      ? '主催者モード：登録済みの枚数も修正できます。'
      : '増えた人はそのまま、減った人は「－」を押してから枚数を入れてください。登録済みの枚数の修正は主催者だけができます。';
  }

  function renderFilters() {
    const opts = [['all', '全員'], ['todo', '未登録'], ['done', '登録済み']];
    mount(filterBox, opts.map(([k, label]) => h('button', {
      class: 'chip', 'aria-pressed': String(filter === k),
      onclick: () => { filter = k; renderFilters(); renderList(); },
    }, label)));
  }

  function row(pl, reg) {
    const registered = reg.has(pl.id);
    const editable = !registered || lv.isAdmin;
    const p = pending.get(pl.id);
    const status = h('div', { class: 'st' + (registered ? ' done' : '') }, registered ? `登録済み ${(reg.get(pl.id) > 0 ? '+' : '') + reg.get(pl.id)}枚` : '未登録');
    const el = h('div', { class: 'chip-row' + (p && pv(p) !== null ? ' pending' : '') });
    if (!editable) {
      const c = reg.get(pl.id);
      mount(el,
        h('div', { style: { minWidth: 0 } }, h('div', { class: 'nm' }, pl.name), status),
        h('div', { class: 'locked num ' + (c > 0 ? 'plus' : c < 0 ? 'minus' : '') }, (c > 0 ? '+' : '') + c));
      return el;
    }
    const state = p ?? { neg: false, digits: '' };
    const neg = h('button', { class: 'neg', type: 'button', 'aria-pressed': String(state.neg), 'aria-label': `${pl.name}をマイナスにする` }, '－');
    const input = h('input', {
      class: 'input', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off',
      value: state.digits, placeholder: registered ? String(Math.abs(reg.get(pl.id))) : '0', 'aria-label': `${pl.name}のチップ枚数`,
    });
    const sync = () => {
      const digits = input.value.normalize('NFKC').replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '').slice(0, 5);
      if (digits !== input.value) input.value = digits;
      const s = { neg: neg.getAttribute('aria-pressed') === 'true', digits };
      if (!s.digits && !s.neg) pending.delete(pl.id); else pending.set(pl.id, s);
      el.classList.toggle('pending', s.digits !== '');
      renderTotal();
    };
    neg.addEventListener('click', () => {
      neg.setAttribute('aria-pressed', String(neg.getAttribute('aria-pressed') !== 'true'));
      sync();
      input.focus();
    });
    input.addEventListener('input', sync);
    input.addEventListener('blur', () => { if (deferred) setTimeout(flushDeferred, 0); });
    input.addEventListener('keydown', (e) => {
      if (e.key === '-') { e.preventDefault(); neg.click(); }
      if (e.key === 'Enter') {
        e.preventDefault();
        const all = [...listBox.querySelectorAll('input')];
        all[all.indexOf(input) + 1]?.focus();
      }
    });
    const del = registered && lv.isAdmin ? h('button', {
      class: 'btn small ghost', type: 'button', 'aria-label': `${pl.name}のチップ登録を取り消す`,
      onclick: async () => {
        if (!(await confirmSheet({ title: `${pl.name}さんのチップ登録を取り消しますか？`, ok: '取り消す', danger: true }))) return;
        try {
          await api.adminDeleteChip(lv.tid, lv.adminPass, pl.id);
          pending.delete(pl.id);
          await lv.refresh(true);
          toast('取り消しました');
        } catch (e) { toastError(e); }
      },
    }, '×') : null;
    mount(el,
      h('div', { style: { minWidth: 0 } }, h('div', { class: 'nm' }, pl.name), status),
      h('div', { class: 'ctl' }, del, neg, input));
    return el;
  }

  function renderList() {
    const reg = chipMap();
    const players = lv.state.players.filter((pl) => matches(pl.name, q.value)
      && (filter === 'all' || (filter === 'todo' ? !reg.has(pl.id) : reg.has(pl.id))));
    if (!lv.state.players.length) {
      mount(listBox, h('p', { class: 'empty' }, 'まだ参加者が登録されていません。'));
      return;
    }
    mount(listBox, players.length ? players.map((pl) => row(pl, reg)) : h('p', { class: 'empty' }, '該当する人はいません'));
  }

  function flushDeferred() {
    if (listBox.contains(document.activeElement)) return;
    deferred = false;
    renderList();
  }

  function update() {
    renderTotal();
    // 入力中に作り直すとキーボードが閉じるので、入力欄から離れるまで待つ
    if (listBox.contains(document.activeElement)) { deferred = true; return; }
    renderList();
  }

  async function save() {
    const reg = chipMap();
    const entries = [...pending.entries()].filter(([, p]) => pv(p) !== null).map(([player_id, p]) => ({ player_id, count: pv(p) }));
    if (!entries.length) return;
    const needsAdmin = entries.some((e) => reg.has(e.player_id));
    let pass = null;
    if (needsAdmin) {
      pass = await ensureAdmin(lv);
      if (!pass) return;
    }
    const sum = entries.reduce((a, e) => a + e.count, 0);
    const ok = await confirmSheet({
      title: `${entries.length}名分のチップを登録しますか？`,
      body: `今回入力した分の合計：${sum > 0 ? '+' : ''}${sum}枚（${fmtPt(sum * lv.state.tournament.rules.chipPt)}pt）。登録後の修正は主催者だけができます。`,
      ok: '登録する',
    });
    if (!ok) return;
    saving = true;
    renderTotal();
    try {
      const r = await api.setChips(lv.tid, lv.code, entries, pass);
      pending.clear();
      await lv.refresh(true);
      const msg = [`${r.inserted + r.updated}名分を登録しました`];
      if (r.skipped.length) msg.push(`${r.skipped.length}名はほかの人が先に登録済みのため変更していません`);
      toast(msg.join('。'), { ms: 4000 });
    } catch (e) {
      toastError(e);
    } finally {
      saving = false;
      if (document.activeElement && listBox.contains(document.activeElement)) document.activeElement.blur();
      renderTotal();
      renderList();
    }
  }

  renderFilters();
  renderTotal();
  renderList();
  return { update };
}
