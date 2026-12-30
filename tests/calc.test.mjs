import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeGame, computeStandings, okaPt, fmtPt, fmtAvgRank, umaLabel } from '../src/calc.js';

const M = { startPoints: 25000, returnPoints: 30000, uma: [30, 10, -10, -30], oka: true, chipPt: 2 };
const g = (...scores) => scores.map((score, i) => ({ playerId: 'p' + i, score }));
const pts = (res) => res.map((x) => x.pt);

test('オカ計算', () => {
  assert.equal(okaPt(M), 20);
  assert.equal(okaPt({ ...M, oka: false }), 0);
});

test('通常の半荘（Mリーグ式）', () => {
  const r = computeGame(g(42000, 31000, 18000, 9000), M);
  // 1位: 12 + 30 + 20 = 62, 2位: 1 + 10 = 11, 3位: -12 - 10 = -22, 4位: -21 - 30 = -51
  assert.deepEqual(pts(r), [62, 11, -22, -51]);
  assert.deepEqual(r.map((x) => x.rank), [1, 2, 3, 4]);
  assert.equal(pts(r).reduce((a, b) => a + b, 0), 0);
});

test('入力順に関係なく正しい順位がつく', () => {
  const r = computeGame(g(9000, 42000, 18000, 31000), M);
  assert.deepEqual(pts(r), [-51, 62, -22, 11]);
  assert.deepEqual(r.map((x) => x.rank), [4, 1, 3, 2]);
});

test('100点単位の端数はそのまま0.1pt単位で反映（丸めなし）', () => {
  const r = computeGame(g(32400, 28100, 22300, 17200), M);
  // 2.4+50, -1.9+10, -7.7-10, -12.8-30
  assert.deepEqual(pts(r), [52.4, 8.1, -17.7, -42.8]);
});

test('マイナス（箱下）', () => {
  const r = computeGame(g(61200, 30500, 10100, -1800), M);
  assert.deepEqual(pts(r), [81.2, 10.5, -29.9, -61.8]);
});

test('2位同点はウマを等分、着順は2.5', () => {
  const r = computeGame(g(40000, 25000, 25000, 10000), M);
  // 2,3位のウマ (10 + -10)/2 = 0
  assert.deepEqual(pts(r), [60, -5, -5, -50]);
  assert.deepEqual(r.map((x) => x.rank), [1, 2.5, 2.5, 4]);
});

test('トップ同点はウマとオカを等分', () => {
  const r = computeGame(g(35000, 35000, 20000, 10000), M);
  // (30 + 10 + 20)/2 = 30 → 5 + 30 = 35
  assert.deepEqual(pts(r), [35, 35, -20, -50]);
  assert.deepEqual(r.map((x) => x.rank), [1.5, 1.5, 3, 4]);
});

test('3者同点（割り切れないケース）', () => {
  const r = computeGame(g(30000, 30000, 30000, 10000), M);
  // (30+10-10+20)/3 = 16.666...
  assert.ok(Math.abs(r[0].pt - 16.666667) < 1e-5);
  assert.equal(fmtPt(r[0].pt), '+16.7');
  assert.equal(r[0].rank, 2);
  assert.ok(Math.abs(pts(r).reduce((a, b) => a + b, 0)) < 1e-5);
});

test('オカ無し・25000返し', () => {
  const r = computeGame(g(40000, 30000, 20000, 10000), { ...M, returnPoints: 25000, oka: false, uma: [10, 5, -5, -10] });
  assert.deepEqual(pts(r), [25, 10, -10, -25]);
});

test('順位表の集計（チップ込み・平均着順・同順位）', () => {
  const state = {
    players: [
      { id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }, { id: 'd', name: 'D' }, { id: 'e', name: 'E' },
    ],
    games: [
      { results: [{ player_id: 'a', score: 42000 }, { player_id: 'b', score: 31000 }, { player_id: 'c', score: 18000 }, { player_id: 'd', score: 9000 }] },
      { results: [{ player_id: 'a', score: 9000 }, { player_id: 'b', score: 18000 }, { player_id: 'c', score: 31000 }, { player_id: 'e', score: 42000 }] },
    ],
    chips: [{ player_id: 'a', count: 3 }, { player_id: 'e', count: -3 }],
  };
  const s = computeStandings(state, M);
  const by = Object.fromEntries(s.map((x) => [x.playerId, x]));
  assert.equal(by.a.gamePt, 11); // 62 - 51
  assert.equal(by.a.chipPt, 6);
  assert.equal(by.a.total, 17);
  assert.equal(by.a.games, 2);
  assert.equal(by.a.avgRank, 2.5);
  assert.equal(by.e.total, 56); // 62 - 6
  assert.equal(by.e.hasChip, true);
  assert.equal(by.b.hasChip, false);
  assert.equal(s[0].playerId, 'e');
  assert.equal(s[0].rank, 1);
  // 合計ゼロサム（チップも±0のとき）
  assert.ok(Math.abs(s.reduce((acc, x) => acc + x.total, 0)) < 1e-9);
});

test('合計ptが同じなら同順位', () => {
  const state = {
    players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
    games: [], chips: [{ player_id: 'a', count: 1 }, { player_id: 'b', count: 1 }],
  };
  const s = computeStandings(state, M);
  assert.deepEqual(s.map((x) => x.rank), [1, 1, 3]);
  assert.equal(s[2].avgRank, null);
});

test('表示フォーマット', () => {
  assert.equal(fmtPt(12.3), '+12.3');
  assert.equal(fmtPt(-4), '-4.0');
  assert.equal(fmtPt(0), '0.0');
  assert.equal(fmtPt(-0.04), '0.0');
  assert.equal(fmtAvgRank(2.3333), '2.33');
  assert.equal(umaLabel([30, 10, -10, -30]), '10-30');
  assert.equal(umaLabel([20, 5, -5, -20]), '5-20');
});

test('精算：合計pt×レート−場代の頭割り（端数は切り上げ）', async () => {
  const { computeSettlement, fmtYen } = await import('../src/calc.js');
  const st = [
    { playerId: 'a', name: 'A', rank: 1, total: 39.5, games: 4, hasChip: true },
    { playerId: 'b', name: 'B', rank: 2, total: 0.3, games: 4, hasChip: true },
    { playerId: 'c', name: 'C', rank: 3, total: -14.6, games: 4, hasChip: true },
    { playerId: 'd', name: 'D', rank: 4, total: -25.2, games: 4, hasChip: true },
    { playerId: 'e', name: '未参加', rank: 5, total: 0, games: 0, hasChip: false },
  ];
  const s = computeSettlement(st, { yenPerPt: 50, venueFee: 10000 });
  assert.equal(s.count, 4);
  assert.equal(s.feeEach, 2500);
  assert.equal(s.surplus, 0);
  assert.deepEqual(s.rows.map((r) => r.winYen), [1975, 15, -730, -1260]);
  assert.deepEqual(s.rows.map((r) => r.netYen), [-525, -2485, -3230, -3760]);
  assert.equal(s.sumWin, 0);
  const s3 = computeSettlement(st, { yenPerPt: 30, venueFee: 1000 });
  assert.equal(s3.feeEach, 250);
  assert.deepEqual(s3.rows.map((r) => r.winYen), [1185, 9, -438, -756]);
  const odd = computeSettlement(st.slice(0, 3), { yenPerPt: 10, venueFee: 1000 });
  assert.equal(odd.feeEach, 334);
  assert.equal(odd.surplus, 2);
  assert.equal(fmtYen(1975), '+1,975円');
  assert.equal(fmtYen(-730), '-730円');
  assert.equal(fmtYen(0), '0円');
});
