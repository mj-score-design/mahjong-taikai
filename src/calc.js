// ポイント計算ロジック（画面に依存しない純粋関数。tests/calc.test.mjs でテスト）
//
// 1半荘のポイント = (素点 − 返し点) / 1000 + ウマ + オカ(1位のみ)
//   オカ = (返し点 − 持ち点) × 4 / 1000   ※オカ有りのときのみ
// 同点：同点者の順位のウマ（とオカ）を合計して等分。着順も平均（例：2位タイ→2.5）。
// トップへのゼロサム調整や丸めは行わない（表示時に小数1桁で表示）。
// 内部計算は「1/1000 pt = 1点」の整数で行い、浮動小数の誤差を避ける。

export const DEFAULT_RULES = Object.freeze({
  startPoints: 25000,
  returnPoints: 30000,
  uma: [10, 5, -5, -10],
  oka: true,
  chipPt: 2,
});

export const RULE_PRESETS = [
  { uma: '5-10', sub: '25000 / 30000', rules: { startPoints: 25000, returnPoints: 30000, uma: [10, 5, -5, -10], oka: true } },
  { uma: '10-20', sub: '25000 / 30000', rules: { startPoints: 25000, returnPoints: 30000, uma: [20, 10, -10, -20], oka: true } },
  { uma: '10-30', sub: '25000 / 30000', rules: { startPoints: 25000, returnPoints: 30000, uma: [30, 10, -10, -30], oka: true } },
];

export function normalizeRules(r = {}) {
  return {
    startPoints: Number(r.startPoints ?? DEFAULT_RULES.startPoints),
    returnPoints: Number(r.returnPoints ?? DEFAULT_RULES.returnPoints),
    uma: (r.uma ?? DEFAULT_RULES.uma).map(Number),
    oka: Boolean(r.oka ?? DEFAULT_RULES.oka),
    chipPt: Number(r.chipPt ?? DEFAULT_RULES.chipPt),
  };
}

/** オカ（pt）。オカ無しなら0 */
export function okaPt(rules) {
  const r = normalizeRules(rules);
  return r.oka ? ((r.returnPoints - r.startPoints) * 4) / 1000 : 0;
}

/** 4人の素点合計の基準値 */
export function expectedTotal(rules) {
  return normalizeRules(rules).startPoints * 4;
}

const clean = (x) => Math.round(x * 1e6) / 1e6;

/**
 * 1半荘の計算
 * @param {{playerId:string, score:number}[]} results 4名分（入力順）
 * @returns {{playerId, score, rank, uma, oka, pt}[]} 入力順のまま返す
 *   rank: 着順（同点は平均）, uma/oka: そのプレイヤーが得たウマ・オカ（pt）, pt: 合計（チップ除く）
 */
export function computeGame(results, rules) {
  const r = normalizeRules(rules);
  const okaMilli = r.oka ? (r.returnPoints - r.startPoints) * 4 : 0;
  const umaMilli = r.uma.map((u) => Math.round(u * 1000));
  const order = results
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i);

  const out = new Array(results.length);
  let pos = 0;
  while (pos < order.length) {
    let end = pos;
    while (end + 1 < order.length && order[end + 1].score === order[pos].score) end++;
    const n = end - pos + 1;
    let umaSum = 0;
    let okaSum = 0;
    for (let k = pos; k <= end; k++) {
      umaSum += umaMilli[k] ?? 0;
      if (k === 0) okaSum += okaMilli;
    }
    const rank = (pos + 1 + end + 1) / 2;
    for (let k = pos; k <= end; k++) {
      const p = order[k];
      const base = p.score - r.returnPoints; // 1点 = 1/1000 pt
      out[p.i] = {
        playerId: p.playerId,
        score: p.score,
        rank,
        uma: clean(umaSum / n / 1000),
        oka: clean(okaSum / n / 1000),
        pt: clean((base + umaSum / n + okaSum / n) / 1000),
      };
    }
    pos = end + 1;
  }
  return out;
}

/**
 * 順位表の集計
 * @param {{players, games, chips}} state get_state の戻り値
 * @returns {{playerId, name, gamePt, chips, chipPt, total, games, avgRank, rankSum, rank, hasChip}[]} 合計pt順
 */
export function computeStandings(state, rules) {
  const r = normalizeRules(rules ?? state.tournament?.rules);
  const map = new Map();
  for (const p of state.players ?? []) {
    map.set(p.id, { playerId: p.id, name: p.name, gamePt: 0, chips: 0, chipPt: 0, total: 0, games: 0, rankSum: 0, avgRank: null, hasChip: false, ranks: [0, 0, 0, 0] });
  }
  for (const g of state.games ?? []) {
    const res = computeGame((g.results ?? []).map((x) => ({ playerId: x.player_id, score: x.score })), r);
    for (const x of res) {
      const s = map.get(x.playerId);
      if (!s) continue;
      s.gamePt += x.pt;
      s.games += 1;
      s.rankSum += x.rank;
      if (Number.isInteger(x.rank)) s.ranks[x.rank - 1] += 1;
    }
  }
  for (const c of state.chips ?? []) {
    const s = map.get(c.player_id);
    if (!s) continue;
    s.chips = c.count;
    s.hasChip = true;
  }
  const list = [...map.values()];
  for (const s of list) {
    s.gamePt = clean(s.gamePt);
    s.chipPt = clean(s.chips * r.chipPt);
    s.total = clean(s.gamePt + s.chipPt);
    s.avgRank = s.games ? s.rankSum / s.games : null;
  }
  list.sort((a, b) => b.total - a.total || b.games - a.games || a.name.localeCompare(b.name, 'ja'));
  let prev = null;
  list.forEach((s, i) => {
    s.rank = prev && Math.abs(prev.total - s.total) < 1e-9 ? prev.rank : i + 1;
    prev = s;
  });
  return list;
}

/** pt 表示（+12.3 / -4.0 / 0.0） */
export function fmtPt(v, { sign = true } = {}) {
  if (v === null || v === undefined || Number.isNaN(v)) return '-';
  const x = Math.round(v * 10) / 10;
  const s = Math.abs(x).toFixed(1);
  if (x > 0) return (sign ? '+' : '') + s;
  if (x < 0) return '-' + s;
  return '0.0';
}

/** 素点表示（32,400） */
export function fmtScore(v) {
  if (v === null || v === undefined || v === '') return '';
  return Number(v).toLocaleString('ja-JP');
}

/** 平均着順（小数第2位まで） */
export function fmtAvgRank(v) {
  return v === null || v === undefined ? '-' : v.toFixed(2);
}

/** ウマの表記（例：[30,10,-10,-30] → "10-30"） */
export function umaLabel(uma) {
  const [a, b, c, d] = uma.map(Number);
  if (a === -d && b === -c) return `${b}-${a}`;
  return uma.map((x) => (x > 0 ? '+' + x : String(x))).join(' / ');
}

/** 精算レート（1pt＝1000点あたりの円） */
export const SETTLE_RATES = [
  { key: '1', label: '点1', yen: 10 },
  { key: '3', label: '点3', yen: 30 },
  { key: '5', label: '点5', yen: 50 },
  { key: '10', label: '点10', yen: 100 },
];

/**
 * 精算：合計pt（チップ込み）×レート − 場代の頭割り。
 * 対象は1局以上打った人かチップを入力した人。場代の頭割りは1円未満を切り上げ、
 * 集めすぎた分は surplus として返す。
 */
export function computeSettlement(standings, { yenPerPt, venueFee = 0 }) {
  const members = standings.filter((s) => s.games > 0 || s.hasChip);
  const n = members.length;
  const fee = Math.max(0, Math.floor(Number(venueFee) || 0));
  const feeEach = n ? Math.ceil(fee / n) : 0;
  const rows = members.map((s) => {
    const win = Math.round(s.total * 10) * yenPerPt / 10; // total は 0.1pt 単位
    const winYen = Math.round(win);
    return { playerId: s.playerId, name: s.name, rank: s.rank, total: s.total, winYen, feeYen: feeEach, netYen: winYen - feeEach };
  });
  const sumWin = rows.reduce((a, r) => a + r.winYen, 0);
  return { rows, count: n, fee, feeEach, surplus: feeEach * n - fee, sumWin, sumNet: rows.reduce((a, r) => a + r.netYen, 0) };
}

/** 円表示（+1,230円 / -500円 / 0円） */
export function fmtYen(v, { sign = true } = {}) {
  const s = Math.abs(v).toLocaleString('ja-JP') + '円';
  if (v > 0) return (sign ? '+' : '') + s;
  if (v < 0) return '-' + s;
  return s;
}
