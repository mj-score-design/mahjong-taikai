// 対局スコア入力（4名選択＋牌テンキー）
import { h, add, mount, matches, signClass, sheet, toast, toastError, promptSheet } from '../ui.js';
import { api } from '../api.js';
import { sessions } from '../store.js';
import { go, ensureAdmin } from '../nav.js';
import { computeGame, expectedTotal, fmtPt, fmtScore } from '../calc.js';

const TABLE_LETTERS = 'ABCDEFGHIJKLMNOP'.split('');

export function InputView(root, lv, query) {
  const editId = query.get('edit');
  const editing = editId ? lv.state.games.find((g) => g.id === editId) : null;
  if (editId && !editing) {
    add(root, h('div', { class: 'empty' }, h('p', null, 'この対局は見つかりませんでした（削除された可能性があります）。'),
      h('a', { class: 'btn', href: `#/t/${lv.tid}/history` }, '履歴に戻る')));
    return {};
  }

  const emptySeat = () => ({ playerId: null, neg: false, digits: '' });
  let seats = [emptySeat(), emptySeat(), emptySeat(), emptySeat()];
  let active = 0;
  let round = '';
  let table = '';
  let saving = false;

  if (editing) {
    round = editing.round_label;
    table = editing.table_label;
    seats = editing.results.map((r) => ({ playerId: r.player_id, neg: r.score < 0, digits: String(Math.abs(r.score)) }));
  } else {
    const s = lv.session;
    const lastGame = lv.state.games[lv.state.games.length - 1];
    round = s.lastRound ?? lastGame?.round_label ?? '第1回戦';
  }

  const tagsBox = h('div', { class: 'tags' });
  const seatsBox = h('div', { class: 'seats' });
  const sumBox = h('div');
  const keypad = buildKeypad();
  const previewBox = h('div');
  const saveBtn = h('button', { class: 'btn primary block', onclick: save }, editing ? '修正を保存する' : 'この結果を登録する');

  add(root, 
    editing ? h('div', { class: 'section small' }, h('strong', null, '対局の修正'), h('p', { class: 'muted' }, '主催者として、登録済みの対局を修正しています。')) : null,
    tagsBox, seatsBox, sumBox, keypad, previewBox, saveBtn,
    editing ? h('button', { class: 'btn ghost block', style: { marginTop: '8px' }, onclick: () => go(`/t/${lv.tid}/history`) }, '修正をやめる') : null,
  );

  const value = (s) => (s.digits === '' ? null : (s.neg ? -1 : 1) * Number(s.digits));
  const expected = () => expectedTotal(lv.state.tournament.rules);
  const filled = () => seats.filter((s) => value(s) !== null);
  const sum = () => filled().reduce((a, s) => a + value(s), 0);

  // ---- 回戦・卓 ----
  function roundsUsed() {
    const seen = [];
    for (const g of lv.state.games) if (g.round_label && !seen.includes(g.round_label)) seen.push(g.round_label);
    return seen;
  }
  function nextRoundLabel(used) {
    let n = 1;
    for (const r of used) {
      const m = r.match(/^第(\d+)回戦$/);
      if (m) n = Math.max(n, Number(m[1]) + 1);
    }
    return `第${n}回戦`;
  }
  function renderTags() {
    const used = roundsUsed();
    const opts = [...used];
    const nxt = nextRoundLabel(used);
    if (!opts.includes(nxt)) opts.push(nxt);
    if (round && !opts.includes(round)) opts.push(round);
    const nTables = Math.max(1, Math.ceil(lv.state.players.length / 4));
    const tables = TABLE_LETTERS.slice(0, Math.min(nTables, TABLE_LETTERS.length)).map((l) => l + '卓');
    if (table && !tables.includes(table)) tables.push(table);
    const doneTables = new Set(lv.state.games.filter((g) => g.round_label === round && g.id !== editId).map((g) => g.table_label));

    mount(tagsBox,
      h('div', null, h('div', { class: 'lbl' }, '回戦'),
        h('div', { class: 'scroll-chips' },
          opts.map((r) => h('button', { class: 'chip', 'aria-pressed': String(r === round), onclick: () => { round = r === round ? '' : r; renderAll(); } }, r)),
          h('button', { class: 'chip', onclick: async () => { const v = await promptSheet({ title: '回戦の名前', label: '例：決勝卓、予選3回戦', value: round }); if (v !== null) { round = v.trim(); renderAll(); } } }, 'その他…'))),
      h('div', null, h('div', { class: 'lbl' }, '卓'),
        h('div', { class: 'scroll-chips' },
          tables.map((t) => h('button', { class: 'chip', 'aria-pressed': String(t === table), onclick: () => { table = t === table ? '' : t; renderAll(); } },
            t, doneTables.has(t) ? ' ✓' : '')),
          h('button', { class: 'chip', onclick: async () => { const v = await promptSheet({ title: '卓の名前', label: '例：1番卓、特別卓', value: table }); if (v !== null) { table = v.trim(); renderAll(); } } }, 'その他…'))),
    );
  }

  // ---- 4名の席 ----
  function renderSeats() {
    const res = previewResults();
    mount(seatsBox, seats.map((s, i) => {
      const v = value(s);
      const pv = res?.find((r) => r.playerId === s.playerId);
      const remainHint = i === active && v === null && filled().length === 3 ? `残り ${fmtScore(expected() - sum())}` : null;
      return h('div', { class: 'seat' + (i === active ? ' active' : '') },
        h('button', { class: 'who', onclick: () => openPicker(i), 'aria-label': `${i + 1}人目の対局者を選ぶ` },
          s.playerId ? h('span', { class: 'n' }, lv.playerName(s.playerId)) : h('span', { class: 'n placeholder' }, `${i + 1}人目を選ぶ`),
          pv ? h('span', { class: 'pv' }, `${pv.rank}着　`, h('span', { class: signClass(pv.pt) }, fmtPt(pv.pt) + 'pt')) : null),
        h('button', { class: 'score', onclick: () => { active = i; renderAll(); }, 'aria-label': `${i + 1}人目の素点` },
          v !== null ? h('span', { class: v < 0 ? 'minus' : '' }, (v < 0 ? '-' : '') + fmtScore(Math.abs(v))) : (s.neg ? h('span', { class: 'minus' }, '-') : h('span', { class: 'ph' }, remainHint ?? '素点')),
          i === active ? h('span', { class: 'caret' }) : null),
      );
    }));
  }

  function renderSum() {
    const n = filled().length;
    const total = sum();
    const diff = total - expected();
    const ok = n === 4 && diff === 0;
    const bad100 = filled().some((s) => value(s) % 100 !== 0);
    let msg;
    if (bad100) msg = '100点単位で入力してください';
    else if (n < 4) msg = `あと${4 - n}人`;
    else if (diff === 0) msg = '合計OK';
    else msg = diff > 0 ? `${fmtScore(diff)}点 多い` : `${fmtScore(-diff)}点 足りない`;
    mount(sumBox, h('div', { class: 'sumbar ' + (ok && !bad100 ? 'ok' : n === 4 || bad100 ? 'ng' : '') },
      h('span', null, '合計 ', h('span', { class: 'num' }, fmtScore(total)), h('span', { class: 'muted' }, ` / ${fmtScore(expected())}`)),
      h('span', null, msg)));
  }

  function previewResults() {
    if (seats.some((s) => !s.playerId || value(s) === null)) return null;
    return computeGame(seats.map((s) => ({ playerId: s.playerId, score: value(s) })), lv.state.tournament.rules);
  }

  function canSave() {
    const ids = seats.map((s) => s.playerId);
    return ids.every(Boolean) && new Set(ids).size === 4 && filled().length === 4
      && sum() === expected() && filled().every((s) => value(s) % 100 === 0);
  }

  function renderPreview() {
    mount(previewBox);
    saveBtn.disabled = !canSave() || saving;
  }

  function renderAll() {
    renderTags();
    renderSeats();
    renderSum();
    renderPreview();
  }

  // ---- テンキー ----
  function buildKeypad() {
    const key = (label, fn, cls = '', aria) => h('button', { type: 'button', class: 'key ' + cls, onclick: fn, 'aria-label': aria ?? label }, label);
    return h('div', { class: 'keypad', role: 'group', 'aria-label': '素点入力キー' },
      key('7', () => press('7')), key('8', () => press('8')), key('9', () => press('9')), key('⌫', back, 'fn', '1文字消す'),
      key('4', () => press('4')), key('5', () => press('5')), key('6', () => press('6')), key('＋/－', sign, 'sign', 'プラスとマイナスを切り替え'),
      key('1', () => press('1')), key('2', () => press('2')), key('3', () => press('3')), key('残り', rest, 'fn', '残りの点数を自動で入れる'),
      key('0', () => press('0')), key('00', () => press('00')), key('C', clearSeat, 'fn', 'この人の素点を消す'), key('次へ', next, 'go', '次の人へ'),
    );
  }
  function press(d) {
    const s = seats[active];
    if (s.digits === '' && d.startsWith('0')) return; // 先頭の0は無視
    if ((s.digits + d).length > 6) return;
    s.digits += d;
    renderAll();
  }
  function back() {
    const s = seats[active];
    if (s.digits) s.digits = s.digits.slice(0, -1);
    else s.neg = false;
    renderAll();
  }
  function sign() {
    seats[active].neg = !seats[active].neg;
    renderAll();
  }
  function clearSeat() {
    seats[active].digits = '';
    seats[active].neg = false;
    renderAll();
  }
  function rest() {
    const others = seats.filter((_, i) => i !== active);
    if (others.some((s) => value(s) === null)) {
      toast('ほかの3人の素点を先に入力してください');
      return;
    }
    const v = expected() - others.reduce((a, s) => a + value(s), 0);
    seats[active].neg = v < 0;
    seats[active].digits = v === 0 ? '0' : String(Math.abs(v));
    renderAll();
  }
  function next() {
    // 未入力の席を優先して次へ
    for (let k = 1; k <= 4; k++) {
      const i = (active + k) % 4;
      if (value(seats[i]) === null) { active = i; renderAll(); return; }
    }
    active = (active + 1) % 4;
    renderAll();
  }
  function onKey(e) {
    if (document.querySelector('.sheet-backdrop')) return;
    if (e.target.closest?.('input, textarea')) return;
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') back();
    else if (e.key === '-') sign();
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); next(); }
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', onKey);

  // ---- 対局者の選択 ----
  function openPicker(seatIndex) {
    active = seatIndex;
    renderAll();
    const playedThisRound = new Set(lv.state.games
      .filter((g) => round && g.round_label === round && g.id !== editId)
      .flatMap((g) => g.results.map((r) => r.player_id)));
    const gameCount = new Map();
    for (const g of lv.state.games) for (const r of g.results) gameCount.set(r.player_id, (gameCount.get(r.player_id) ?? 0) + 1);
    const q = h('input', { class: 'input', type: 'search', placeholder: '名前で絞り込み（ひらがな可）', autocomplete: 'off' });
    const onlyNew = h('input', { type: 'checkbox', checked: !!round && playedThisRound.size > 0 });
    const list = h('div', { class: 'picker-list' });
    const taken = new Set(seats.map((s, i) => (i !== seatIndex ? s.playerId : null)).filter(Boolean));

    sheet((close) => {
      const choose = (pid) => {
        seats[seatIndex].playerId = pid;
        // 次の空席へ
        const nextEmpty = seats.findIndex((s) => !s.playerId);
        close();
        if (nextEmpty >= 0) setTimeout(() => openPicker(nextEmpty), 60);
        else {
          active = seats.findIndex((s) => value(s) === null);
          if (active < 0) active = 0;
          renderAll();
        }
      };
      const renderList = () => {
        const players = lv.state.players.filter((p) => matches(p.name, q.value) && (!onlyNew.checked || !playedThisRound.has(p.id)));
        mount(list, players.length ? players.map((p) => h('button', {
          type: 'button',
          class: (taken.has(p.id) ? 'taken' : '') + (playedThisRound.has(p.id) ? ' dim' : ''),
          onclick: () => choose(p.id),
        }, p.name, h('small', null, playedThisRound.has(p.id) ? `${round} 入力済` : `${gameCount.get(p.id) ?? 0}局`)))
          : h('p', { class: 'muted small', style: { gridColumn: '1 / -1' } }, onlyNew.checked && !q.value ? 'この回戦の未入力者はいません' : '該当する名前がありません'));
      };
      q.addEventListener('input', renderList);
      onlyNew.addEventListener('change', renderList);
      renderList();

      const addForm = h('form', { class: 'row', style: { marginTop: '14px' }, onsubmit: async (e) => {
        e.preventDefault();
        const nm = (q.value || '').trim();
        if (!nm) { toast('名前を検索欄に入力してから登録してください'); q.focus(); return; }
        try {
          await api.addPlayers(lv.tid, lv.code, [nm]);
          await lv.refresh(true);
          const p = lv.state.players.find((x) => x.name === nm.replace(/\s+/g, ' '));
          if (p) choose(p.id);
        } catch (err) { toastError(err); }
      } }, h('span', { class: 'grow muted small' }, '名簿にいない人は、検索欄に名前を入れて'), h('button', { class: 'btn small', type: 'submit' }, '新規登録'));

      return h('div', null,
        h('h2', null, `${seatIndex + 1}人目を選ぶ`),
        h('div', { class: 'search' }, q),
        round ? h('label', { class: 'toggle' }, onlyNew, `${round}でまだ入力されていない人だけ`) : null,
        list,
        seats[seatIndex].playerId ? h('button', { class: 'btn ghost block', style: { marginTop: '10px' }, onclick: () => { seats[seatIndex].playerId = null; close(); renderAll(); } }, '選択を外す') : null,
        addForm,
      );
    });
  }

  // ---- 保存 ----
  async function save() {
    if (!canSave() || saving) return;
    const results = seats.map((s) => ({ player_id: s.playerId, score: value(s) }));
    saving = true;
    renderPreview();
    try {
      if (editing) {
        const pass = await ensureAdmin(lv);
        if (!pass) return;
        await api.adminUpdateGame(lv.tid, pass, editId, round, table, results);
        await lv.refresh(true);
        toast('修正を保存しました');
        go(`/t/${lv.tid}/history`);
        return;
      }
      await api.addGame(lv.tid, lv.code, round, table, results);
      sessions.set(lv.tid, { lastRound: round });
      const names = seats.map((s) => lv.playerName(s.playerId)).join('・');
      seats = [emptySeat(), emptySeat(), emptySeat(), emptySeat()];
      active = 0;
      table = '';
      await lv.refresh(true);
      toast(`登録しました（${names}）`);
      window.scrollTo({ top: 0 });
    } catch (e) {
      toastError(e);
    } finally {
      saving = false;
      renderAll();
    }
  }

  renderAll();
  return {
    update: renderAll,
    destroy: () => document.removeEventListener('keydown', onKey),
  };
}
