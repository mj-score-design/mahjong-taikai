// お試しモード用：端末の localStorage に保存する疑似サーバー。
// supabase/schema.sql の関数と同じ引数・同じチェック・同じエラーメッセージを返す。
import { ApiError } from './errors.js';

const KEY = 'mj-demo-db-v1';

let memory = null; // localStorage が使えない環境用
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* 使えない環境 */ }
  return memory ? JSON.parse(memory) : { tournaments: {} };
}
function save(db) {
  memory = JSON.stringify(db);
  try { localStorage.setItem(KEY, memory); } catch { /* メモリ上のみ */ }
}
const fail = (m, code) => { throw new ApiError(m, code); };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
const now = () => new Date().toISOString();
function randomId(n) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * 32)];
  return s;
}
const squash = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim();

function validateRules(r) {
  if (!r || typeof r !== 'object') fail('ルール設定が不正です');
  const sp = Number(r.startPoints), rp = Number(r.returnPoints), chip = Number(r.chipPt);
  if (!Number.isInteger(sp) || sp < 1000 || sp > 1000000 || sp % 100) fail('持ち点（原点）が不正です');
  if (!Number.isInteger(rp) || rp < 1000 || rp > 1000000 || rp % 100) fail('返し点が不正です');
  if (!Array.isArray(r.uma) || r.uma.length !== 4) fail('ウマは4つの数値で指定してください');
  if (r.uma.some((u) => typeof u !== 'number' || !Number.isFinite(u) || Math.abs(u) > 1000)) fail('ウマの値が不正です');
  if (typeof r.oka !== 'boolean') fail('オカ有無の指定が不正です');
  if (!Number.isFinite(chip) || chip < 0 || chip > 10000) fail('チップ単価が不正です');
  return { startPoints: sp, returnPoints: rp, uma: r.uma, oka: r.oka, chipPt: chip };
}

function getT(db, tid) {
  const t = db.tournaments[tid];
  if (!t) fail('大会が見つかりません', 'P0002');
  return t;
}
function checkCode(db, tid, code) {
  const t = getT(db, tid);
  if (String(code ?? '').trim() === t.code) { t._role = 'player'; return t; }
  if (code === t.admin) { t._role = 'admin'; return t; }
  fail('合言葉が違います', '28P01');
}
function checkAdmin(db, tid, pass) {
  const t = getT(db, tid);
  if (pass !== t.admin) fail('主催者パスフレーズが違います', '28P01');
  return t;
}
const bump = (t) => { t.version += 1; };

function checkDupInRound(t, round, results, selfId) {
  if (!round) return;
  const ids = new Set(results.map((r) => r.player_id));
  const dup = new Set();
  for (const g of t.games) {
    if (g.id === selfId || g.round_label !== round) continue;
    for (const r of g.results) if (ids.has(r.player_id)) dup.add(t.players.find((p) => p.id === r.player_id)?.name);
  }
  if (dup.size) fail(`${[...dup].join('、')}さんは${round}ですでに入力されています。同じ対局を2回登録していないか確認してください`, 'P0003');
}

function validateResults(t, results) {
  if (!Array.isArray(results) || results.length !== 4) fail('対局者は4名を指定してください');
  const ids = new Set();
  let total = 0;
  for (const e of results) {
    if (!e?.player_id || e.score === null || e.score === undefined) fail('対局者または素点が未入力です');
    if (ids.has(e.player_id)) fail('同じ人が2回選ばれています');
    if (!t.players.some((p) => p.id === e.player_id)) fail('大会に登録されていない参加者が含まれています');
    if (e.score % 100 !== 0) fail('素点は100点単位で入力してください');
    ids.add(e.player_id);
    total += e.score;
  }
  const sp = t.rules.startPoints;
  if (total !== sp * 4) fail(`素点の合計が ${sp * 4} 点になっていません（現在 ${total} 点）`);
  return results.map((e) => ({ player_id: e.player_id, score: Number(e.score) }));
}

const fns = {
  ping: () => 1,
  create_tournament(db, { p_name, p_held_on, p_rules, p_admin_pass, p_code }) {
    const rules = validateRules(p_rules);
    if (!squash(p_name)) fail('大会名を入力してください');
    if ((p_admin_pass ?? '').length < 8) fail('主催者パスフレーズは8文字以上にしてください');
    if (!String(p_code ?? '').trim()) fail('参加者用の合言葉を入力してください');
    if (String(p_code).trim() === p_admin_pass) fail('合言葉と主催者パスフレーズは別のものにしてください');
    const id = randomId(10);
    db.tournaments[id] = {
      id, name: squash(p_name), held_on: p_held_on, rules, admin: p_admin_pass, code: String(p_code).trim(),
      version: 1, created_at: now(), players: [], games: [], chips: [],
    };
    return id;
  },
  get_version(db, { p_tid, p_code }) {
    return checkCode(db, p_tid, p_code).version;
  },
  get_state(db, { p_tid, p_code }) {
    const t = checkCode(db, p_tid, p_code);
    const role = t._role;
    delete t._role;
    const full = role === 'admin';
    return {
      role,
      tournament: { id: t.id, name: t.name, held_on: t.held_on, rules: t.rules, version: t.version, created_at: t.created_at },
      players: t.players,
      games: t.games.map(({ _undo, ...g }) => (full ? g : { ...g, results: g.results.map((r) => ({ player_id: r.player_id })) })),
      chips: t.chips.map(({ _undo, ...c }) => (full ? c : { player_id: c.player_id })),
    };
  },
  add_players(db, { p_tid, p_code, p_names }) {
    const t = checkCode(db, p_tid, p_code);
    const added = [], skipped = [];
    for (const raw of p_names ?? []) {
      const nm = squash(raw);
      if (!nm) continue;
      if (nm.length > 40) fail(`名前が長すぎます（40文字まで）：${nm.slice(0, 20)}`);
      if (t.players.some((p) => p.name === nm)) { skipped.push(nm); continue; }
      if (t.players.length >= 200) fail('参加者は200名までです');
      const p = { id: uuid(), name: nm, created_at: now() };
      t.players.push(p);
      added.push({ id: p.id, name: nm });
    }
    if (added.length) bump(t);
    return { added, skipped };
  },
  add_game(db, { p_tid, p_code, p_round, p_table, p_results, p_game_id, p_undo_token }) {
    const t = checkCode(db, p_tid, p_code);
    if (p_game_id && t.games.some((g) => g.id === p_game_id)) return p_game_id; // 再送
    const results = validateResults(t, p_results);
    checkDupInRound(t, squash(p_round).slice(0, 40), results, p_game_id);
    const g = { id: p_game_id || uuid(), round_label: squash(p_round).slice(0, 40), table_label: squash(p_table).slice(0, 40), created_at: now(), updated_at: now(), results, _undo: p_undo_token || null };
    t.games.push(g);
    bump(t);
    return g.id;
  },
  undo_game(db, { p_tid, p_code, p_game_id, p_undo_token }) {
    const t = checkCode(db, p_tid, p_code);
    const g = t.games.find((x) => x.id === p_game_id);
    if (!g) return null;
    if (!g._undo || g._undo !== p_undo_token) fail('この対局は、登録した端末からしか取り消せません');
    if (Date.now() - new Date(g.created_at).getTime() > 5 * 60 * 1000) fail('登録から5分を過ぎたため取り消せません。主催者に修正を頼んでください');
    t.games = t.games.filter((x) => x.id !== p_game_id);
    bump(t);
    return null;
  },
  undo_chips(db, { p_tid, p_code, p_undo_token }) {
    const t = checkCode(db, p_tid, p_code);
    if (!p_undo_token) fail('取り消し用の情報がありません');
    const mine = t.chips.filter((c) => c._undo === p_undo_token);
    if (mine.some((c) => Date.now() - new Date(c.created_at).getTime() > 5 * 60 * 1000)) fail('登録から5分を過ぎたため取り消せません。主催者に修正を頼んでください');
    t.chips = t.chips.filter((c) => c._undo !== p_undo_token);
    if (mine.length) bump(t);
    return mine.length;
  },
  set_chips(db, { p_tid, p_code, p_entries, p_admin_pass, p_undo_token }) {
    const t = checkCode(db, p_tid, p_code);
    const isAdmin = !!p_admin_pass;
    if (isAdmin) checkAdmin(db, p_tid, p_admin_pass);
    let inserted = 0, updated = 0;
    const skipped = [];
    for (const e of p_entries ?? []) {
      if (!e?.player_id || e.count === null || e.count === undefined) continue;
      if (!t.players.some((p) => p.id === e.player_id)) fail('大会に登録されていない参加者が含まれています');
      const ex = t.chips.find((c) => c.player_id === e.player_id);
      if (ex) {
        if (isAdmin) { ex.count = e.count; ex.updated_at = now(); ex._undo = null; updated++; } else skipped.push(e.player_id);
      } else {
        t.chips.push({ player_id: e.player_id, count: e.count, created_at: now(), updated_at: now(), _undo: p_undo_token || null });
        inserted++;
      }
    }
    if (inserted + updated) bump(t);
    return { inserted, updated, skipped };
  },
  verify_admin(db, { p_tid, p_pass }) {
    checkAdmin(db, p_tid, p_pass);
    return true;
  },
  admin_update_game(db, { p_tid, p_pass, p_game_id, p_round, p_table, p_results }) {
    const t = checkAdmin(db, p_tid, p_pass);
    const g = t.games.find((x) => x.id === p_game_id);
    if (!g) fail('対局が見つかりません');
    g.results = validateResults(t, p_results);
    checkDupInRound(t, squash(p_round).slice(0, 40), g.results, g.id);
    g._undo = null;
    g.round_label = squash(p_round).slice(0, 40);
    g.table_label = squash(p_table).slice(0, 40);
    g.updated_at = now();
    bump(t);
  },
  admin_delete_game(db, { p_tid, p_pass, p_game_id }) {
    const t = checkAdmin(db, p_tid, p_pass);
    t.games = t.games.filter((g) => g.id !== p_game_id);
    bump(t);
  },
  admin_delete_chip(db, { p_tid, p_pass, p_player_id }) {
    const t = checkAdmin(db, p_tid, p_pass);
    t.chips = t.chips.filter((c) => c.player_id !== p_player_id);
    bump(t);
  },
  admin_rename_player(db, { p_tid, p_pass, p_player_id, p_name }) {
    const t = checkAdmin(db, p_tid, p_pass);
    const nm = squash(p_name);
    if (!nm || nm.length > 40) fail('名前は1〜40文字で入力してください');
    if (t.players.some((p) => p.name === nm && p.id !== p_player_id)) fail('同じ名前の参加者がすでにいます');
    const p = t.players.find((x) => x.id === p_player_id);
    if (p) p.name = nm;
    bump(t);
  },
  admin_delete_player(db, { p_tid, p_pass, p_player_id }) {
    const t = checkAdmin(db, p_tid, p_pass);
    if (t.games.some((g) => g.results.some((r) => r.player_id === p_player_id))) {
      fail('この参加者には対局記録があるため削除できません。先に対局を削除してください');
    }
    t.chips = t.chips.filter((c) => c.player_id !== p_player_id);
    t.players = t.players.filter((p) => p.id !== p_player_id);
    bump(t);
  },
  admin_delete_tournament(db, { p_tid, p_pass }) {
    checkAdmin(db, p_tid, p_pass);
    delete db.tournaments[p_tid];
  },
  admin_update_tournament(db, { p_tid, p_pass, p_name, p_held_on, p_rules, p_new_code, p_new_admin_pass }) {
    const t = checkAdmin(db, p_tid, p_pass);
    const rules = validateRules(p_rules);
    if (!squash(p_name)) fail('大会名を入力してください');
    if (rules.startPoints !== t.rules.startPoints && t.games.length) fail('対局が登録された後は持ち点（原点）を変更できません');
    t.name = squash(p_name);
    t.held_on = p_held_on;
    t.rules = rules;
    if (p_new_code && String(p_new_code).trim()) t.code = String(p_new_code).trim();
    if (p_new_admin_pass) {
      if (p_new_admin_pass.length < 8) fail('主催者パスフレーズは8文字以上にしてください');
      t.admin = p_new_admin_pass;
    }
    bump(t);
  },
};

export function createMockBackend() {
  return {
    async rpc(fn, args) {
      await new Promise((r) => setTimeout(r, 120));
      // 本物と同じく、圏外では通信エラーにする
      if (navigator.onLine === false) throw new ApiError('通信できませんでした。電波の状態を確認して、もう一度お試しください', 'network');
      const db = load();
      const f = fns[fn];
      if (!f) throw new ApiError('unknown rpc ' + fn);
      const before = JSON.stringify(db);
      const out = f(db, args ?? {});
      for (const t of Object.values(db.tournaments)) delete t._role;
      if (JSON.stringify(db) !== before) save(db);
      return JSON.parse(JSON.stringify(out ?? null));
    },
  };
}
