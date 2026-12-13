// 対局入力：① 卓 → ② 4人（1着から順にタップ）→ ③ 点数（3人分、4人目は自動）→ 完了
// 方針：考えずに押せること。検索なし・キーボードなし・スクロールなし。
import { h, add, mount, signClass, toast, toastError, confirmSheet, promptSheet } from '../ui.js';
import { api } from '../api.js';
import { sessions } from '../store.js';
import { go, ensureAdmin } from '../nav.js';
import { keypad, bindKeys } from '../keypad.js';
import { computeGame, expectedTotal, fmtPt, fmtScore } from '../calc.js';
import { outbox, newId, newToken, remainLabel } from '../outbox.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRST'.split('');
const MAX_DIGITS = 4; // 100点単位で4桁 = 999,900点まで

export function InputView(root, lv, query) {
  root.classList.add('fit');
  const editId = query.get('edit');
  const editing = editId && lv.isAdmin ? lv.state.games.find((g) => g.id === editId) : null;
  if (editId && !editing) {
    root.classList.remove('fit');
    add(root, h('div', { class: 'empty' },
      h('p', null, lv.isAdmin ? 'この対局は見つかりませんでした（削除された可能性があります）。' : '対局の修正は主催者だけができます。'),
      h('a', { class: 'btn', href: lv.isAdmin ? `#/t/${lv.tid}/history` : `#/t/${lv.tid}/input` }, lv.isAdmin ? '履歴に戻る' : '入力画面へ')));
    return {};
  }

  const blank = () => ({ neg: false, d: '' });
  let step = 'table';
  let round = '';
  let table = '';
  let sel = [];
  let scores = [blank(), blank(), blank(), blank()];
  let manual4 = false;
  let active = 0;
  let showAll = false;
  let roundManual = false; // 回戦を自分で切り替えたら、自動では動かさない
  let saving = false;
  let lastSaved = null;
  let doneShown = false; // 完了マークの動きは最初の1回だけ

  // ---------- 回戦・卓の計算 ----------
  const games = () => lv.viewGames.filter((g) => g.id !== editId);
  const nTables = () => Math.max(1, Math.floor(lv.state.players.length / 4));
  const tableNames = () => {
    const list = LETTERS.slice(0, Math.min(nTables(), LETTERS.length)).map((l) => l + '卓');
    for (const g of games()) if (g.round_label === round && g.table_label && !list.includes(g.table_label)) list.push(g.table_label);
    return list;
  };
  const gamesIn = (r) => games().filter((g) => g.round_label === r);
  const roundNum = (r) => Number((r.match(/^第(\d+)回戦$/) ?? [])[1] ?? 0);
  function roundList() {
    const used = [];
    for (const g of games()) if (g.round_label && !used.includes(g.round_label)) used.push(g.round_label);
    const maxN = Math.max(0, ...used.map(roundNum));
    const next = `第${maxN + 1}回戦`;
    if (!used.includes(next)) used.push(next);
    return used;
  }
  function autoRound() {
    const list = roundList();
    const last = games()[games().length - 1]?.round_label;
    if (!last) return list[0];
    // その回戦の全卓が入力済みなら次の回戦へ
    if (gamesIn(last).length >= nTables()) {
      const i = list.indexOf(last);
      return list[Math.min(i + 1, list.length - 1)];
    }
    return last;
  }
  const playedInRound = () => new Set(gamesIn(round).flatMap((g) => g.results.map((r) => r.player_id)));

  // ---------- 点数の計算 ----------
  const val = (s) => (s.d === '' ? null : (s.neg ? -1 : 1) * Number(s.d) * 100);
  const expected = () => expectedTotal(lv.state.tournament.rules);
  function values() {
    const v = scores.map(val);
    if (!manual4 && v[0] !== null && v[1] !== null && v[2] !== null) v[3] = expected() - v[0] - v[1] - v[2];
    return v;
  }
  const complete = () => values().every((x) => x !== null);
  const sumOk = () => complete() && values().reduce((a, b) => a + b, 0) === expected();

  // ---------- 状態の初期化 ----------
  if (editing) {
    const ordered = [...editing.results].sort((a, b) => b.score - a.score);
    round = editing.round_label;
    table = editing.table_label;
    sel = ordered.map((r) => r.player_id);
    scores = ordered.map((r) => ({ neg: r.score < 0, d: String(Math.abs(r.score) / 100) }));
    manual4 = true;
    step = 'scores';
    active = -1;
  } else {
    round = autoRound();
  }

  // ---------- 描画 ----------
  const pad = keypad({
    onDigit: (d) => { if (step === 'scores') typeDigit(d); },
    onBack: () => { if (step === 'scores') backspace(); },
    onMinus: () => { if (step === 'scores') toggleMinus(); },
    onClear: () => { if (step === 'scores') clearRow(); },
    onGo: () => { if (step === 'scores') nextRow(); },
  });
  const unbind = bindKeys({
    onDigit: (d) => { if (step === 'scores' && active >= 0) typeDigit(d); },
    onBack: () => { if (step === 'scores' && active >= 0) backspace(); },
    onMinus: () => { if (step === 'scores' && active >= 0) toggleMinus(); },
    onGo: () => { if (step === 'scores') { if (active >= 0) nextRow(); else save(); } },
  });

  function stepsBar() {
    const order = ['table', 'players', 'scores'];
    const idx = order.indexOf(step);
    const tag = [round, table].filter(Boolean).join(' ') || '卓';
    const item = (i, label, target) => h('button', {
      type: 'button',
      class: i < idx || step === 'done' ? 'done' : i === idx ? 'now' : '',
      disabled: !(i < idx) || step === 'done',
      onclick: () => { step = target; render(); },
    }, label);
    return h('div', { class: 'steps' },
      item(0, `① ${tag}`, 'table'),
      item(1, sel.length === 4 && idx > 1 ? '② 4人 ✓' : '② 4人', 'players'),
      item(2, '③ 点数', 'scores'));
  }

  function render() {
    if (step === 'table') mount(root, stepsBar(), ...viewTable());
    else if (step === 'players') mount(root, stepsBar(), ...viewPlayers());
    else if (step === 'scores') mount(root, stepsBar(), ...viewScores());
    else mount(root, ...viewDone());
  }

  // ① 卓
  function viewTable() {
    const list = roundList();
    const ri = list.indexOf(round);
    let entered = new Set(gamesIn(round).map((g) => g.table_label));
    const tables = tableNames();
    const done = tables.filter((t) => entered.has(t)).length;
    const pick = async (t) => {
      // 押した瞬間に最新を確認（ほかの端末が今まさに入力した卓かもしれない）。圏外なら手元の情報で進む
      if (!entered.has(t)) {
        await Promise.race([lv.refresh(), new Promise((r) => setTimeout(r, 1500))]);
        entered = new Set(gamesIn(round).map((g) => g.table_label));
      }
      if (entered.has(t) && !(await confirmSheet({
        title: `${round} ${t}は入力済みです`,
        body: '同じ対局を2回登録しないよう注意してください。別の半荘として入力しますか？',
        ok: '入力する',
      }))) return;
      table = t;
      step = 'players';
      render();
    };
    if (!lv.state.players.length) {
      return [h('div', { class: 'empty' }, h('p', null, 'まだ参加者が登録されていません。'),
        lv.isAdmin ? h('a', { class: 'btn primary', href: `#/t/${lv.tid}/menu` }, '参加者を登録する') : h('p', null, '主催者に登録を依頼してください。'))];
    }
    return [
      notices(),
      h('div', { class: 'q' }, 'どの卓の結果ですか？'),
      h('div', { class: 'round-pick' },
        h('button', { class: 'arrow', type: 'button', 'aria-label': '前の回戦', disabled: ri <= 0, onclick: () => { round = list[ri - 1]; roundManual = true; render(); } }, '‹'),
        h('div', { class: 'label' }, round, h('small', null, `${done} / ${tables.length}卓 入力済み`)),
        h('button', { class: 'arrow', type: 'button', 'aria-label': '次の回戦', disabled: ri >= list.length - 1, onclick: () => { round = list[ri + 1]; roundManual = true; render(); } }, '›')),
      h('div', { class: 'grid ' + (tables.length <= 4 ? 'c2' : 'c3') },
        tables.map((t) => h('button', {
          type: 'button', class: 'cell table' + (entered.has(t) ? ' entered' : ''), onclick: () => pick(t),
        }, t, entered.has(t) ? h('small', null, '✓ 入力済み') : null))),
      h('div', { class: 'link-row' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { table = ''; step = 'players'; render(); } }, '卓を指定せずに入力')),
    ];
  }

  // 未送信・送信エラー・取り消せる登録のお知らせ
  function notices() {
    const items = outbox.items(lv.tid).filter((x) => x.kind === 'game' || x.kind === 'undo-game');
    const recent = outbox.recent(lv.tid).filter((x) => x.kind === 'game').slice(-2);
    if (!items.length && !recent.length) return null;
    return h('div', { class: 'notices' },
      items.map((x) => h('div', { class: 'notice ' + (x.status === 'failed' ? 'ng' : 'wait') },
        h('span', { class: 'grow' }, x.status === 'failed' ? `送信できませんでした（${x.label}）：${x.error}` : `未送信：${x.label}（電波が戻ったら自動で送ります）`),
        x.status === 'failed' ? h('button', { class: 'btn small', onclick: () => outbox.retry(x.id) }, '再送') : null,
        x.status === 'failed'
          ? h('button', { class: 'btn small', onclick: async () => { if (await confirmSheet({ title: `${x.label}を破棄しますか？`, body: '破棄すると、この入力は送られません。', ok: '破棄する', danger: true })) outbox.discard(x.id); } }, '破棄')
          : h('button', { class: 'btn small', onclick: () => outbox.flush() }, '今すぐ送る'))),
      recent.map((x) => h('div', { class: 'notice ok' },
        h('span', { class: 'grow' }, `${x.label} を登録しました`),
        h('button', {
          class: 'btn small', onclick: async () => {
            if (!(await confirmSheet({ title: `${x.label}の登録を取り消しますか？`, body: '取り消したあと、もう一度入力してください。', ok: '取り消す', danger: true }))) return;
            try { await outbox.undo(x.id); await lv.refresh(true); toast('取り消しました'); render(); } catch (e) { toastError(e); }
          },
        }, '取り消す', h('span', { class: 'remain', dataset: { sent: String(x.sentAt) } }, ` ${remainLabel(x.sentAt)}`)))),
    );
  }

  // ② 4人
  function viewPlayers() {
    const played = playedInRound();
    const all = lv.state.players;
    const hiddenCount = all.filter((p) => played.has(p.id) && !sel.includes(p.id)).length;
    const list = showAll ? all : all.filter((p) => !played.has(p.id) || sel.includes(p.id));
    const n = list.length;
    const cols = n <= 8 ? 'c2' : n <= 18 ? 'c3' : n <= 32 ? 'c4' : 'c5';
    const tap = (pid) => {
      const i = sel.indexOf(pid);
      if (i >= 0) sel.splice(i, 1);
      else if (sel.length < 4) sel.push(pid);
      render();
      if (sel.length === 4 && i < 0) {
        setTimeout(() => {
          if (step === 'players' && sel.length === 4) { step = 'scores'; active = firstEmptyRow(); render(); }
        }, 280);
      }
    };
    const addNew = async () => {
      const nm = await promptSheet({ title: '名簿にない人を追加', label: '名前', ok: '追加して選ぶ' });
      if (!nm || !nm.trim()) return;
      try {
        await api.addPlayers(lv.tid, lv.code, [nm]);
        await lv.refresh(true);
        const p = lv.state.players.find((x) => x.name === nm.trim().replace(/\s+/g, ' '));
        if (p && !sel.includes(p.id)) tap(p.id); else render();
      } catch (e) { toastError(e); }
    };
    return [
      h('div', { class: 'q' }, '対局した4人を、1着から順にタップ'),
      h('div', { class: 'slots' }, [0, 1, 2, 3].map((i) => {
        const pid = sel[i];
        return h('button', {
          type: 'button', class: 'slot' + (pid ? ' filled' : i === sel.length ? ' next' : ''),
          onclick: () => { if (pid) tap(pid); }, 'aria-label': pid ? `${i + 1}着 ${lv.playerName(pid)}（タップで外す）` : `${i + 1}着`,
        }, h('small', null, `${i + 1}着`), pid ? lv.playerName(pid) : '');
      })),
      h('div', { class: `grid ${cols}${n > 28 && cols !== 'c5' ? ' dense' : ''}` },
        list.length ? list.map((p) => {
          const i = sel.indexOf(p.id);
          return h('button', {
            type: 'button', class: 'cell' + (i >= 0 ? ' sel' : '') + (played.has(p.id) && i < 0 ? ' played' : ''), onclick: () => tap(p.id),
          }, i >= 0 ? h('span', { class: 'badge' }, `${i + 1}着`) : null, h('span', { class: 'n' }, p.name));
        }) : h('p', { class: 'muted', style: { gridColumn: '1 / -1', textAlign: 'center' } }, 'この回戦の全員が入力済みです')),
      h('div', { class: 'link-row' },
        hiddenCount && !showAll ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { showAll = true; render(); } }, `入力済みの${hiddenCount}人も表示`) : null,
        showAll ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { showAll = false; render(); } }, '未入力の人だけ表示') : null,
        h('button', { class: 'btn ghost', type: 'button', onclick: addNew }, '＋ 名簿にない人')),
    ];
  }

  // ③ 点数
  function firstEmptyRow() {
    return scores.findIndex((s, k) => s.d === '' && (k < 3 || manual4));
  }
  function viewScores() {
    const v = values();
    const res = complete() ? computeGame(sel.map((pid, i) => ({ playerId: pid, score: v[i] })), lv.state.tournament.rules) : null;
    const rows = sel.map((pid, i) => {
      const s = scores[i];
      const isAuto = i === 3 && !manual4 && v[3] !== null;
      const shown = v[i];
      const r = res?.[i];
      const caret = i === active ? h('span', { class: 'caret' }) : null;
      let sc;
      if (shown !== null) {
        const neg = shown < 0;
        const head = fmtScore(Math.abs(shown)).slice(0, -2) || '0';
        sc = h('span', { class: 'sc' + (neg ? ' minus' : '') },
          (neg ? '−' : '') + (Math.abs(shown) === 0 ? '' : head), h('span', { class: 'z' }, Math.abs(shown) === 0 ? '0' : '00'),
          caret, isAuto ? h('span', { class: 'auto' }, '自動計算') : null);
      } else if (s.neg) {
        sc = h('span', { class: 'sc minus' }, '−', caret);
      } else {
        sc = h('span', { class: 'sc' }, h('span', { class: 'ph' }, i === 3 && !manual4 ? '自動' : '点数'), caret);
      }
      return h('button', {
        type: 'button', class: 'srow' + (i === active ? ' active' : ''),
        onclick: () => {
          active = i;
          if (i === 3 && !manual4) {
            manual4 = true;
            const x = v[3];
            scores[3] = x === null ? blank() : { neg: x < 0, d: String(Math.abs(x) / 100) };
          }
          render();
        },
      },
      h('span', { class: 'rk' }, String(i + 1), h('small', null, '着')),
      h('span', { style: { minWidth: 0 } },
        h('span', { class: 'nm' }, lv.playerName(pid)),
        r ? h('span', { class: 'pt ' + signClass(r.pt) }, `${Number.isInteger(r.rank) ? r.rank : r.rank.toFixed(1)}着 ${fmtPt(r.pt)}pt`) : null),
      sc);
    });
    const total = complete() ? values().reduce((a, b) => a + b, 0) : null;
    const warn = complete() && !sumOk()
      ? h('div', { class: 'sum-warn' }, `合計が${fmtScore(total)}点です。${fmtScore(expected())}点になるように直してください`)
      : null;
    const confirming = active < 0;
    const lastRow = manual4 ? 3 : 2;
    pad.update({ goLabel: active >= lastRow ? '確認' : '次へ', minusOn: active >= 0 && scores[active]?.neg });
    return [
      h('div', { class: 'score-rows' }, rows),
      warn,
      h('div', { class: 'spacer' }),
      confirming
        ? h('div', { style: { flex: 'none' } },
          h('p', { class: 'muted', style: { textAlign: 'center', margin: '0 0 10px' } }, '直すときは、その人の行をタップ'),
          h('button', { class: 'btn primary block huge', disabled: !sumOk() || saving, onclick: save }, editing ? '修正を保存する' : 'この内容で登録する'))
        : pad.el,
    ];
  }

  function typeDigit(d) {
    if (active < 0) return;
    const s = scores[active];
    if (s.d === '0') s.d = '';
    if (s.d.length >= MAX_DIGITS) return;
    s.d += d;
    if (active === 3) manual4 = true;
    render();
  }
  function backspace() {
    if (active < 0) return;
    const s = scores[active];
    if (s.d) s.d = s.d.slice(0, -1);
    else s.neg = false;
    if (active === 3 && !s.d && !s.neg && !editing) manual4 = false;
    render();
  }
  function toggleMinus() {
    if (active < 0) return;
    scores[active].neg = !scores[active].neg;
    if (active === 3) manual4 = true;
    render();
  }
  function clearRow() {
    if (active < 0) return;
    scores[active] = blank();
    if (active === 3 && !editing) manual4 = false;
    render();
  }
  function nextRow() {
    if (active < 0) return;
    if (scores[active].d === '' && !(active === 3 && !manual4)) {
      toast(`${lv.playerName(sel[active])}さんの点数を入れてください`);
      return;
    }
    const lastRow = manual4 ? 3 : 2;
    if (active >= lastRow) {
      const empty = firstEmptyRow();
      active = empty >= 0 && empty !== active ? empty : -1;
    } else {
      active += 1;
    }
    render();
  }

  // ---------- 保存 ----------
  async function save() {
    if (!sumOk() || saving) return;
    const v = values();
    const results = sel.map((pid, i) => ({ player_id: pid, score: v[i] }));
    saving = true;
    render();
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
      const item = {
        id: newId(), tid: lv.tid, code: lv.code, kind: 'game', token: newToken(),
        label: [round, table].filter(Boolean).join(' ') || '対局', args: { round, table, results },
      };
      await outbox.submit(item);
      sessions.set(lv.tid, { lastRound: round });
      lastSaved = { id: item.id, round, table, results: [...results].sort((a, b) => b.score - a.score) };
      step = 'done';
      doneShown = false;
      lv.refresh(true);
    } catch (e) {
      if (e.code === 'MJ409') {
        // 別の端末で先に入力されていた：やめるか、直して登録するかを選んでもらう
        saving = false;
        lv.refresh(true);
        const stop = await confirmSheet({ title: 'この対局はすでに入力されています', body: e.message, ok: '入力をやめて戻る' });
        if (stop) { resetForNext(); return; }
      } else {
        toastError(e);
      }
    } finally {
      saving = false;
      if (root.isConnected) render();
    }
  }

  function savedStatus(id) {
    const q = outbox.items(lv.tid).find((x) => x.id === id);
    if (q) return { state: q.status === 'failed' ? 'failed' : 'queued', error: q.error };
    const r = outbox.recent(lv.tid).find((x) => x.id === id);
    if (r) return { state: 'sent', sentAt: r.sentAt };
    return { state: 'final' };
  }

  async function undoSaved() {
    const ok = await confirmSheet({
      title: 'この登録を取り消しますか？',
      body: '取り消すと点数の画面に戻るので、直してからもう一度登録してください。',
      ok: '取り消す', danger: true,
    });
    if (!ok) return;
    try {
      await outbox.undo(lastSaved.id);
      await lv.refresh(true);
      step = 'scores';
      active = -1;
      render();
      toast('取り消しました', { ms: 1800 });
    } catch (e) { toastError(e); }
  }

  function viewDone() {
    const s = lastSaved;
    const st = savedStatus(s.id);
    setTimeout(() => { doneShown = true; }, 0);
    const queued = st.state === 'queued' || st.state === 'failed';
    return [h('div', { class: 'done-box' },
      h('div', { class: 'done-mark' + (queued ? ' wait' : '') + (doneShown ? ' static' : ''), 'aria-hidden': 'true' }, queued ? '…' : '✓'),
      h('h2', null, queued ? 'この端末に保存しました' : '登録しました'),
      queued ? h('p', { class: 'offline-note' }, st.state === 'failed' ? `送信できませんでした：${st.error}` : '電波が戻ったら自動で送ります（未送信）') : null,
      h('p', { class: 'muted', style: { margin: 0, fontSize: '18px' } }, [s.round, s.table].filter(Boolean).join(' ')),
      h('div', { class: 'done-list' }, s.results.map((r, i) => h('div', null,
        h('span', { class: 'r' }, `${i + 1}着`),
        h('span', null, lv.playerName(r.player_id)),
        h('span', { class: 's' + (r.score < 0 ? ' minus' : '') }, fmtScore(r.score))))),
      h('button', { class: 'btn primary block huge', onclick: resetForNext }, '次の卓を入力する'),
      st.state !== 'final' ? h('button', { class: 'btn ghost block undo-btn', onclick: undoSaved },
        '登録を取り消して直す', st.state === 'sent' ? h('span', { class: 'remain', dataset: { sent: String(st.sentAt) } }, `（あと${remainLabel(st.sentAt)}）`) : null) : null,
    )];
  }

  function resetForNext() {
    sel = [];
    scores = [blank(), blank(), blank(), blank()];
    manual4 = false;
    active = 0;
    table = '';
    showAll = false;
    round = autoRound();
    roundManual = false;
    step = 'table';
    render();
  }

  const tick = setInterval(() => {
    for (const el of root.querySelectorAll('.remain[data-sent]')) {
      const sent = Number(el.dataset.sent);
      if (Date.now() - sent >= 5 * 60 * 1000) { render(); return; }
      el.textContent = el.textContent.startsWith('（') ? `（あと${remainLabel(sent)}）` : ` ${remainLabel(sent)}`;
    }
  }, 1000);

  render();
  return {
    update: () => {
      // 卓を選ぶ画面では、ほかの端末の入力で回戦が埋まったら次の回戦へ自動で進む
      if (step === 'table' && !editing && !roundManual) round = autoRound();
      if (step === 'table' || step === 'players' || step === 'done') render();
    },
    destroy: () => { unbind(); clearInterval(tick); root.classList.remove('fit'); },
  };
}
