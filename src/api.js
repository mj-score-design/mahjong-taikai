// サーバー（Supabase の RPC）呼び出し。設定が空なら端末内のお試しバックエンドを使う。
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { createMockBackend } from './mock.js';
import { ApiError, isTemporary } from './errors.js';

export { ApiError };

export const isDemo = !SUPABASE_URL || new URLSearchParams(location.search).has('demo');

async function supabaseRpc(fn, args) {
  const headers = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' };
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  let res;
  try {
    res = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(args),
    });
  } catch {
    throw new ApiError('通信できませんでした。電波の状態を確認して、もう一度お試しください', 'network');
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    if (isTemporary(res.status, data)) {
      throw new ApiError('サーバーが応答しません。少し待ってからもう一度お試しください', 'server');
    }
    throw new ApiError(data?.message || `エラーが発生しました（${res.status}）`, data?.code);
  }
  return data;
}

const backend = isDemo ? createMockBackend() : { rpc: supabaseRpc };
const rpc = (fn, args) => backend.rpc(fn, args);

export const api = {
  createTournament: ({ name, heldOn, rules, adminPass, code }) =>
    rpc('create_tournament', { p_name: name, p_held_on: heldOn || null, p_rules: rules, p_admin_pass: adminPass, p_code: code }),
  getState: (tid, code) => rpc('get_state', { p_tid: tid, p_code: code }),
  getVersion: (tid, code) => rpc('get_version', { p_tid: tid, p_code: code }),
  addPlayers: (tid, code, names) => rpc('add_players', { p_tid: tid, p_code: code, p_names: names }),
  addGame: (tid, code, round, table, results, { gameId = null, undoToken = null } = {}) =>
    rpc('add_game', { p_tid: tid, p_code: code, p_round: round, p_table: table, p_results: results, p_game_id: gameId, p_undo_token: undoToken }),
  undoGame: (tid, code, gameId, undoToken) => rpc('undo_game', { p_tid: tid, p_code: code, p_game_id: gameId, p_undo_token: undoToken }),
  setChips: (tid, code, entries, adminPass = null, undoToken = null) =>
    rpc('set_chips', { p_tid: tid, p_code: code, p_entries: entries, p_admin_pass: adminPass, p_undo_token: undoToken }),
  undoChips: (tid, code, undoToken) => rpc('undo_chips', { p_tid: tid, p_code: code, p_undo_token: undoToken }),
  verifyAdmin: (tid, pass) => rpc('verify_admin', { p_tid: tid, p_pass: pass }),
  adminUpdateGame: (tid, pass, gameId, round, table, results) =>
    rpc('admin_update_game', { p_tid: tid, p_pass: pass, p_game_id: gameId, p_round: round, p_table: table, p_results: results }),
  adminDeleteGame: (tid, pass, gameId) => rpc('admin_delete_game', { p_tid: tid, p_pass: pass, p_game_id: gameId }),
  adminDeleteChip: (tid, pass, playerId) => rpc('admin_delete_chip', { p_tid: tid, p_pass: pass, p_player_id: playerId }),
  adminRenamePlayer: (tid, pass, playerId, name) =>
    rpc('admin_rename_player', { p_tid: tid, p_pass: pass, p_player_id: playerId, p_name: name }),
  adminDeletePlayer: (tid, pass, playerId) => rpc('admin_delete_player', { p_tid: tid, p_pass: pass, p_player_id: playerId }),
  adminDeleteTournament: (tid, pass) => rpc('admin_delete_tournament', { p_tid: tid, p_pass: pass }),
  adminUpdateTournament: (tid, pass, { name, heldOn, rules, newCode = null, newAdminPass = null }) =>
    rpc('admin_update_tournament', {
      p_tid: tid, p_pass: pass, p_name: name, p_held_on: heldOn || null, p_rules: rules,
      p_new_code: newCode, p_new_admin_pass: newAdminPass,
    }),
};
