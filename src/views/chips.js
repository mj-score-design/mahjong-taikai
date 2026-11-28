// チップ一括入力：全員の名前を1画面に並べ、タップ→テンキーで枚数。検索なし・キーボードなし。
import { h, mount, toast, toastError, confirmSheet } from '../ui.js';
import { api } from '../api.js';
import { keypad, bindKeys } from '../keypad.js';
import { fmtPt } from '../calc.js';

const MAX_DIGITS = 3;

export function ChipsView(root, lv) {
  root.classList.add('fit');
  const pending = new Map(); // playerId -> { neg, d }
  let active = null;
  let saving = false;

  const registered = () => new Map(lv.state.chips.map((c) => [c.player_id, c.count ?? null]));
  const val = (p) => (p.d === '' ? null : (p.neg ? -1 : 1) * Number(p.d));
  const editable = (pid) => !registered().has(pid) || lv.isAdmin;

  function firstOpen(after = null) {
    const ps = lv.state.players;
    const start = after ? ps.findIndex((p) => p.id === after) + 1 : 0;
    for (let k = 0; k < ps.length; k++) {
      const p = ps[(start + k) % ps.length];
      if (!registered().has(p.id) && !(pending.has(p.id) && val(pending.get(p.id)) !== null)) return p.id;
    }
    return null;
  }

  const pad = keypad({
    onDigit: (d) => typeDigit(d),
    onBack: () => backspace(),
    onMinus: () => toggleMinus(),
    onClear: () => { if (active) { pending.delete(active); render(); } },
    onGo: () => nextPerson(),
    compact: true,
  });
  const unbind = bindKeys({
    onDigit: (d) => typeDigit(d), onBack: () => backspace(), onMinus: () => toggleMinus(), onGo: () => nextPerson(),
  });

  function cur() {
    if (!active) return null;
    if (!pending.has(active)) {
      const r = registered().get(active);
      pending.set(active, r !== undefined && r !== null ? { neg: r < 0, d: String(Math.abs(r)) } : { neg: false, d: '' });
    }
    return pending.get(active);
  }
  function typeDigit(d) {
    const p = cur();
    if (!p) return;
    if (p.d === '0') p.d = '';
    if (p.d.length >= MAX_DIGITS) return;
    p.d += d;
    render();
  }
  function backspace() {
    const p = cur();
    if (!p) return;
    if (p.d) p.d = p.d.slice(0, -1); else p.neg = false;
    render();
  }
  function toggleMinus() {
    const p = cur();
    if (!p) return;
    p.neg = !p.neg;
    render();
  }
  function nextPerson() {
    if (!active) return;
    active = firstOpen(active);
    render();
  }

  function tapTile(pid) {
    if (!editable(pid)) {
      toast('登録済みです。直すときは主催者に頼んでください');
      return;
    }
    active = pid;
    render();
  }

  function pendingEntries() {
    const reg = registered();
    return [...pending.entries()]
      .filter(([pid, p]) => val(p) !== null && (!reg.has(pid) || reg.get(pid) !== val(p)))
      .map(([player_id, p]) => ({ player_id, count: val(p) }));
  }

  function render() {
    const players = lv.state.players;
    if (!players.length) {
      mount(root, h('div', { class: 'empty' }, h('p', null, 'まだ参加者が登録されていません。')));
      return;
    }
    const reg = registered();
    const entries = pendingEntries();
    // 合計：登録済み（主催者は枚数が見える）＋今回の入力分
    let total = 0;
    let totalKnown = true;
    for (const p of players) {
      const pp = pending.get(p.id);
      if (pp && val(pp) !== null) total += val(pp);
      else if (reg.has(p.id)) { const c = reg.get(p.id); if (c === null) totalKnown = false; else total += c; }
    }
    const done = players.filter((p) => reg.has(p.id)).length;
    const n = players.length;
    const cols = n <= 8 ? 'c2' : n <= 18 ? 'c3' : n <= 32 ? 'c4' : 'c5';

    const tiles = players.map((p) => {
      const pp = pending.get(p.id);
      const v = pp ? val(pp) : null;
      const isReg = reg.has(p.id);
      const changed = v !== null && (!isReg || reg.get(p.id) !== v);
      let sub;
      if (changed || (p.id === active && v !== null)) sub = h('span', { class: 'v' + (v === 0 ? ' zero' : v < 0 ? ' minus' : ' plus') }, (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v));
      else if (isReg) sub = h('small', null, lv.isAdmin && reg.get(p.id) !== null ? `✓ ${reg.get(p.id) > 0 ? '+' : ''}${reg.get(p.id)}` : '✓ 済');
      else if (pp && pp.neg) sub = h('span', { class: 'v minus' }, '−');
      else sub = null;
      return h('button', {
        type: 'button',
        class: 'cell ctile' + (p.id === active ? ' active' : changed ? ' pending' : isReg ? ' done' : ''),
        onclick: () => tapTile(p.id),
        'aria-label': `${p.name}${isReg ? '（登録済み）' : changed ? `（${v}枚）` : '（未入力）'}`,
      }, h('span', { class: 'n' }, p.name), sub);
    });

    const p = active ? cur() : null;
    const v = p ? val(p) : null;
    const activeName = active ? lv.playerName(active) : '';
    pad.update({ goLabel: '次の人', minusOn: p?.neg });

    mount(root,
      h('div', { class: 'chip-sum' },
        h('div', { class: 'box ' + (!totalKnown ? '' : total === 0 ? 'ok' : 'ng') },
          h('span', null, totalKnown ? (entries.length ? '合計' : '合計（0でOK）') : '今回の合計'),
          h('b', null, (total > 0 ? '+' : total < 0 ? '−' : '') + Math.abs(total) + '枚')),
        entries.length
          ? h('button', { class: 'btn primary', disabled: saving, onclick: save }, `${entries.length}人分を登録`)
          : h('div', { class: 'box' }, h('span', null, '登録済み'), h('b', null, `${done}/${n}`)),
      ),
      h('div', { class: `grid ${cols}${n > 28 && cols !== 'c5' ? ' dense' : ''}` }, tiles),
      active
        ? h('div', { class: 'chip-pad' },
          h('div', { class: 'who' }, h('b', null, `${activeName} さん`),
            h('span', { class: 'v' + (v < 0 || p?.neg ? ' minus' : v > 0 ? ' plus' : '') }, v === null ? (p?.neg ? '−' : '–') : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}枚`)),
          pad.el)
        : h('div', { class: 'chip-pad' },
          entries.length
            ? h('button', { class: 'btn primary block huge', disabled: saving, onclick: save }, `${entries.length}人分を登録する`)
            : h('p', { class: 'muted', style: { textAlign: 'center' } }, done === n ? '全員の登録が終わりました' : '名前をタップして枚数を入力')),
    );
  }

  async function save() {
    const entries = pendingEntries();
    if (!entries.length || saving) return;
    const reg = registered();
    const needsAdmin = entries.some((e) => reg.has(e.player_id));
    const sum = entries.reduce((a, e) => a + e.count, 0);
    const ok = await confirmSheet({
      title: `${entries.length}人分のチップを登録しますか？`,
      body: `今回入力した分の合計：${sum > 0 ? '+' : ''}${sum}枚（${fmtPt(sum * lv.state.tournament.rules.chipPt)}pt）。登録したあとの修正は主催者だけができます。`,
      ok: '登録する',
    });
    if (!ok) return;
    saving = true;
    render();
    try {
      const r = await api.setChips(lv.tid, lv.code, entries, needsAdmin ? lv.adminPass : null);
      pending.clear();
      await lv.refresh(true);
      active = firstOpen();
      const msg = [`${r.inserted + r.updated}人分を登録しました`];
      if (r.skipped.length) msg.push(`${r.skipped.length}人は先に別の人が登録済みでした`);
      toast(msg.join('。'), { ms: 4000 });
    } catch (e) {
      toastError(e);
    } finally {
      saving = false;
      if (root.isConnected) render();
    }
  }

  active = firstOpen();
  render();
  return {
    update: render,
    destroy: () => { unbind(); root.classList.remove('fit'); },
  };
}
