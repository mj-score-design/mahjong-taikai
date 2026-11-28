// 順位表
import { h, add, mount, matches, signClass, sheet, timeLabel, toast } from '../ui.js';
import { computeStandings, computeGame, fmtPt, fmtAvgRank, fmtScore } from '../calc.js';

const COLS = [
  { key: 'rank', label: '順位', cls: 'c-rank', dir: 1, title: '現在の順位' },
  { key: 'name', label: '名前', cls: 'c-name', dir: 1, title: 'プレイヤー名' },
  { key: 'total', label: '合計', cls: 'c-total', dir: -1, title: '合計pt（チップ込み）' },
  { key: 'gamePt', label: '素点等', dir: -1, title: '素点・ウマオカ計（チップ除く）' },
  { key: 'chips', label: 'チップ', dir: -1, title: 'チップ枚数と換算pt' },
  { key: 'games', label: '局', dir: -1, title: '対局数' },
  { key: 'avgRank', label: '平均着', dir: 1, title: '平均着順' },
];

export function RankView(root, lv) {
  let sort = { key: 'rank', dir: 1 };
  const q = h('input', { class: 'input', type: 'search', placeholder: '名前で絞り込み', autocomplete: 'off' });
  const meBox = h('div');
  const tableBox = h('div', { class: 'table-wrap' });
  const updated = h('p', { class: 'updated' });

  const legend = h('p', { class: 'hint' }, '合計＝素点等（素点・ウマ・オカ）＋チップ換算pt。チップ欄は上が枚数、下がpt。見出しを押すと並べ替えます。');
  add(root, h('div', { class: 'rank-tools' }, h('div', { class: 'search' }, q), meBox), tableBox, legend, updated);
  q.addEventListener('input', renderTable);

  let standings = [];

  function render() {
    standings = computeStandings(lv.state);
    renderMe();
    renderTable();
    renderUpdated();
  }

  function renderMe() {
    const me = standings.find((s) => s.playerId === lv.me);
    if (!me) {
      mount(meBox);
      return;
    }
    mount(meBox, h('button', { class: 'me-card', style: { width: '100%', border: 0, textAlign: 'left' }, onclick: () => openPlayer(me.playerId) },
      h('div', { class: 'rk' }, String(me.rank), h('small', null, '位')),
      h('div', { style: { minWidth: 0 } },
        h('div', { class: 'nm' }, me.name),
        h('div', { class: 'sub' }, `${me.games}局　平均${fmtAvgRank(me.avgRank)}着　チップ${me.hasChip ? (me.chips > 0 ? '+' : '') + me.chips + '枚' : '未入力'}`)),
      h('div', { class: 'tt ' + signClass(me.total) }, fmtPt(me.total))));
  }

  function sortedRows() {
    const rows = standings.filter((s) => matches(s.name, q.value));
    const { key, dir } = sort;
    const val = (s) => (key === 'rank' ? s.rank : s[key]);
    rows.sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (key === 'name') return dir * String(va).localeCompare(String(vb), 'ja');
      return dir * (va - vb) || a.rank - b.rank;
    });
    return rows;
  }

  function renderTable() {
    const rows = sortedRows();
    if (!standings.length) {
      mount(tableBox, h('div', { class: 'empty' },
        h('p', null, 'まだ参加者が登録されていません。'),
        h('a', { class: 'btn primary', href: `#/t/${lv.tid}/menu` }, '参加者を登録する')));
      return;
    }
    const head = h('tr', null, COLS.map((c) =>
      h('th', { class: c.cls, 'aria-sort': sort.key === c.key ? (sort.dir === -1 ? 'descending' : 'ascending') : null, scope: 'col', title: c.title },
        h('button', {
          type: 'button',
          onclick: () => {
            sort = sort.key === c.key ? { key: c.key, dir: -sort.dir } : { key: c.key, dir: c.dir };
            renderTable();
          },
        }, c.label))));
    const body = rows.map((s) => h('tr', {
      class: [s.playerId === lv.me ? 'me' : '', s.rank === 1 ? 'top1' : ''].join(' '),
      onclick: () => openPlayer(s.playerId),
    },
      h('td', { class: 'c-rank' }, String(s.rank)),
      h('td', { class: 'c-name' }, s.name),
      h('td', { class: 'c-total num ' + signClass(s.total) }, fmtPt(s.total)),
      h('td', { class: 'num c-sm ' + signClass(s.gamePt) }, fmtPt(s.gamePt)),
      h('td', { class: 'num c-sm' }, s.hasChip ? `${s.chips > 0 ? '+' : ''}${s.chips}` : h('span', { class: 'muted' }, '－'),
        s.hasChip ? h('span', { class: 'sub2' }, fmtPt(s.chipPt) + 'pt') : null),
      h('td', { class: 'num c-sm' }, String(s.games)),
      h('td', { class: 'num c-sm' }, fmtAvgRank(s.avgRank)),
    ));
    mount(tableBox, h('table', { class: 'rank' }, h('thead', null, head), h('tbody', null, body)),
      rows.length ? null : h('p', { class: 'empty' }, '該当する名前がありません'));
  }

  function renderUpdated() {
    const t = lv.lastSync ? new Date(lv.lastSync) : null;
    updated.textContent = lv.error
      ? `更新できていません：${lv.error.message}`
      : t ? `自動更新中（最終確認 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}）` : '';
  }

  function openPlayer(pid) {
    const s = standings.find((x) => x.playerId === pid);
    const rules = lv.state.tournament.rules;
    const games = lv.state.games
      .filter((g) => g.results.some((r) => r.player_id === pid))
      .map((g) => {
        const res = computeGame(g.results.map((r) => ({ playerId: r.player_id, score: r.score })), rules);
        return { g, mine: res.find((r) => r.playerId === pid) };
      })
      .reverse();
    sheet((close) => h('div', null,
      h('h2', null, s.name),
      h('dl', { class: 'kv' },
        h('dt', null, '順位'), h('dd', null, `${s.rank}位`),
        h('dt', null, '合計'), h('dd', { class: 'num ' + signClass(s.total) }, fmtPt(s.total) + 'pt'),
        h('dt', null, '素点ウマオカ'), h('dd', { class: 'num' }, fmtPt(s.gamePt) + 'pt'),
        h('dt', null, 'チップ'), h('dd', { class: 'num' }, s.hasChip ? `${s.chips}枚（${fmtPt(s.chipPt)}pt）` : '未入力'),
        h('dt', null, '着順'), h('dd', { class: 'num' }, `1着${s.ranks[0]}　2着${s.ranks[1]}　3着${s.ranks[2]}　4着${s.ranks[3]}（平均${fmtAvgRank(s.avgRank)}）`),
      ),
      h('h3', null, `対局（${games.length}）`),
      games.length ? games.map(({ g, mine }) => h('div', { class: 'player-row' },
        h('span', { class: 'grow' }, [g.round_label, g.table_label].filter(Boolean).join(' ') || timeLabel(g.created_at)),
        h('span', { class: 'num muted' }, `${mine.rank}着　${fmtScore(mine.score)}`),
        h('span', { class: 'num ' + signClass(mine.pt), style: { minWidth: '4em', textAlign: 'right', fontWeight: 700 } }, fmtPt(mine.pt)))) : h('p', { class: 'muted' }, 'まだ対局がありません'),
      lv.me !== pid ? h('button', { class: 'btn block', style: { marginTop: '16px' }, onclick: () => { lv.setMe(pid); toast(`${s.name}さんを自分として表示します`); close(); } }, 'これは自分です') : null,
    ));
  }

  render();
  const tick = setInterval(renderUpdated, 1000);
  return { update: render, destroy: () => clearInterval(tick) };
}
