// 対局履歴
import { h, add, mount, matches, signClass, timeLabel, toast, toastError, confirmSheet } from '../ui.js';
import { api } from '../api.js';
import { go, ensureAdmin } from '../nav.js';
import { computeGame, fmtPt, fmtScore } from '../calc.js';

export function HistoryView(root, lv) {
  let round = '';
  let table = '';
  const q = h('input', { class: 'input', type: 'search', placeholder: '参加者名で絞り込み', autocomplete: 'off' });
  const filterBox = h('div', { class: 'tags', style: { marginTop: '10px' } });
  const listBox = h('div');
  add(root, h('div', { class: 'search' }, q), filterBox, listBox);
  q.addEventListener('input', renderList);

  const uniq = (arr) => [...new Set(arr.filter(Boolean))];

  function renderFilters() {
    const rounds = uniq(lv.state.games.map((g) => g.round_label));
    const tables = uniq(lv.state.games.map((g) => g.table_label)).sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
    const chipRow = (label, opts, cur, set) => opts.length ? h('div', null, h('div', { class: 'lbl' }, label),
      h('div', { class: 'scroll-chips' },
        h('button', { class: 'chip', 'aria-pressed': String(cur === ''), onclick: () => { set(''); render(); } }, 'すべて'),
        opts.map((o) => h('button', { class: 'chip', 'aria-pressed': String(cur === o), onclick: () => { set(o); render(); } }, o)))) : null;
    mount(filterBox,
      chipRow('回戦', rounds, round, (v) => { round = v; }),
      chipRow('卓', tables, table, (v) => { table = v; }));
  }

  function renderList() {
    const rules = lv.state.tournament.rules;
    const games = lv.state.games
      .filter((g) => (!round || g.round_label === round) && (!table || g.table_label === table))
      .filter((g) => !q.value || g.results.some((r) => matches(lv.playerName(r.player_id), q.value)))
      .slice()
      .reverse();
    if (!lv.state.games.length) {
      mount(listBox, h('div', { class: 'empty' }, h('p', null, 'まだ対局が登録されていません。'),
        h('a', { class: 'btn primary', href: `#/t/${lv.tid}/input` }, '対局結果を入力する')));
      return;
    }
    mount(listBox,
      h('p', { class: 'muted small' }, `${games.length}件（全${lv.state.games.length}半荘）`),
      games.map((g) => {
        const res = computeGame(g.results.map((r) => ({ playerId: r.player_id, score: r.score })), rules);
        const order = [...res].sort((a, b) => a.rank - b.rank);
        return h('article', { class: 'game' },
          h('header', null,
            h('span', { class: 't' }, [g.round_label, g.table_label].filter(Boolean).join('　') || 'ラベルなし'),
            h('span', { class: 'tm' }, timeLabel(g.created_at) + (g.updated_at && g.updated_at !== g.created_at ? '（修正済）' : ''))),
          order.map((x) => h('div', { class: 'res' + (x.playerId === lv.me ? ' hl' : '') },
            h('span', { class: 'r' }, Number.isInteger(x.rank) ? `${x.rank}` : x.rank.toFixed(1)),
            h('span', null, lv.playerName(x.playerId)),
            h('span', { class: 's' }, fmtScore(x.score)),
            h('span', { class: 'p ' + signClass(x.pt) }, fmtPt(x.pt)))),
          lv.isAdmin ? h('footer', null,
            h('button', { class: 'btn small', onclick: () => go(`/t/${lv.tid}/input?edit=${g.id}`) }, '修正'),
            h('button', { class: 'btn small danger', onclick: () => remove(g) }, '削除')) : null,
        );
      }),
      lv.isAdmin ? null : h('p', { class: 'hint', style: { marginTop: '12px' } }, '登録済みの対局の修正・削除は、メニューから主催者ログインすると行えます。'),
    );
  }

  async function remove(g) {
    const names = g.results.map((r) => lv.playerName(r.player_id)).join('・');
    const ok = await confirmSheet({
      title: 'この対局を削除しますか？',
      body: `${[g.round_label, g.table_label].filter(Boolean).join(' ')}　${names}。削除すると元に戻せません。`,
      ok: '削除する', danger: true,
    });
    if (!ok) return;
    const pass = await ensureAdmin(lv);
    if (!pass) return;
    try {
      await api.adminDeleteGame(lv.tid, pass, g.id);
      await lv.refresh(true);
      toast('削除しました');
    } catch (e) { toastError(e); }
  }

  function render() {
    renderFilters();
    renderList();
  }
  render();
  return { update: render };
}
