// 順位表（主催者のみ）
import { h, add, mount, signClass, sheet, timeLabel } from '../ui.js';
import { computeStandings, computeGame, fmtPt, fmtAvgRank, fmtScore } from '../calc.js';

const SORTS = [
  { key: 'rank', label: '合計pt順', dir: 1 },
  { key: 'gamePt', label: '素点ウマオカ', dir: -1 },
  { key: 'chips', label: 'チップ', dir: -1 },
  { key: 'games', label: '対局数', dir: -1 },
  { key: 'avgRank', label: '平均着順', dir: 1 },
];

export function RankView(root, lv) {
  let sort = SORTS[0];
  const sortBox = h('div', { class: 'sortbar', role: 'group', 'aria-label': '並べ替え' });
  const listBox = h('div');
  const updated = h('p', { class: 'updated' });
  const settleBtn = h('a', { class: 'btn block settle-go', href: `#/t/${lv.tid}/settle` }, '精算する（レート・場代）');
  add(root, settleBtn, sortBox, listBox,
    h('p', { class: 'hint' }, '合計pt＝素点ウマオカ（素点・ウマ・オカ）＋チップ換算pt。名前をタップすると対局の一覧が出ます。'),
    updated);
  let standings = [];

  function render() {
    standings = computeStandings(lv.state);
    mount(sortBox, SORTS.map((s) => h('button', {
      class: 'chip', 'aria-pressed': String(sort === s), onclick: () => { sort = s; render(); },
    }, s.label)));
    if (!standings.length) {
      mount(listBox, h('div', { class: 'empty' }, h('p', null, 'まだ参加者が登録されていません。'),
        h('a', { class: 'btn primary', href: `#/t/${lv.tid}/menu` }, '参加者を登録する')));
      settleBtn.hidden = true;
      return;
    }
    settleBtn.hidden = !standings.some((s) => s.games > 0);
    const rows = [...standings].sort((a, b) => {
      const va = a[sort.key], vb = b[sort.key];
      if (va === null) return 1;
      if (vb === null) return -1;
      return sort.dir * (va - vb) || a.rank - b.rank;
    });
    mount(listBox, h('div', { class: 'rank-list' }, rows.map((s) => h('button', {
      type: 'button', class: 'rrow' + (s.rank === 1 ? ' top' : ''), onclick: () => openPlayer(s.playerId),
    },
    h('span', { class: 'rk' }, String(s.rank)),
    h('span', { class: 'nm' }, s.name),
    h('span', { class: 'tt ' + signClass(s.total) }, fmtPt(s.total)),
    h('span', { class: 'sub' },
      h('span', null, '素点等', h('b', { class: signClass(s.gamePt) }, fmtPt(s.gamePt))),
      h('span', null, 'チ', h('b', null, s.hasChip ? `${s.chips > 0 ? '+' : ''}${s.chips}` : '－')),
      h('span', null, h('b', null, String(s.games)), '局'),
      h('span', null, '平均', h('b', null, fmtAvgRank(s.avgRank))))))));
    renderUpdated();
  }

  function renderUpdated() {
    const t = lv.lastSync ? new Date(lv.lastSync) : null;
    const pad = (n) => String(n).padStart(2, '0');
    updated.textContent = lv.error ? `更新できていません：${lv.error.message}`
      : t ? `自動更新中（${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())} 確認）` : '';
  }

  function openPlayer(pid) {
    const s = standings.find((x) => x.playerId === pid);
    const rules = lv.state.tournament.rules;
    const games = lv.state.games.filter((g) => g.results.some((r) => r.player_id === pid)).map((g) => ({
      g, mine: computeGame(g.results.map((r) => ({ playerId: r.player_id, score: r.score })), rules).find((r) => r.playerId === pid),
    })).reverse();
    sheet(() => h('div', null,
      h('h2', null, `${s.rank}位　${s.name}`),
      h('dl', { class: 'kv' },
        h('dt', null, '合計'), h('dd', { class: 'num ' + signClass(s.total) }, fmtPt(s.total) + 'pt'),
        h('dt', null, '素点ウマオカ'), h('dd', { class: 'num' }, fmtPt(s.gamePt) + 'pt'),
        h('dt', null, 'チップ'), h('dd', { class: 'num' }, s.hasChip ? `${s.chips}枚（${fmtPt(s.chipPt)}pt）` : '未入力'),
        h('dt', null, '着順'), h('dd', { class: 'num' }, `1着${s.ranks[0]} 2着${s.ranks[1]} 3着${s.ranks[2]} 4着${s.ranks[3]}`)),
      h('h3', null, `対局（${games.length}）`),
      games.length ? games.map(({ g, mine }) => h('div', { class: 'player-row' },
        h('span', { class: 'grow' }, [g.round_label, g.table_label].filter(Boolean).join(' ') || timeLabel(g.created_at)),
        h('span', { class: 'num muted' }, `${Number.isInteger(mine.rank) ? mine.rank : mine.rank.toFixed(1)}着 ${fmtScore(mine.score)}`),
        h('span', { class: 'num ' + signClass(mine.pt), style: { minWidth: '4.2em', textAlign: 'right', fontWeight: 700 } }, fmtPt(mine.pt))))
        : h('p', { class: 'muted' }, 'まだ対局がありません'),
    ));
  }

  render();
  const tick = setInterval(renderUpdated, 1000);
  return { update: render, destroy: () => clearInterval(tick) };
}
