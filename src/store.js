// 端末内の記憶（合言葉・自分の名前・主催者ログイン）と、大会データの自動更新
import { api } from './api.js';
import { outbox } from './outbox.js';

const SKEY = 'mj-sessions-v1';

function readAll() {
  try { return JSON.parse(localStorage.getItem(SKEY)) ?? {}; } catch { return {}; }
}
function writeAll(all) {
  try { localStorage.setItem(SKEY, JSON.stringify(all)); } catch { /* 容量不足などは無視 */ }
}

export const sessions = {
  get(tid) { return readAll()[tid] ?? null; },
  set(tid, patch) {
    const all = readAll();
    all[tid] = { ...(all[tid] ?? {}), ...patch, lastOpened: Date.now() };
    writeAll(all);
    return all[tid];
  },
  remove(tid) {
    const all = readAll();
    delete all[tid];
    writeAll(all);
  },
  list() {
    return Object.entries(readAll())
      .map(([id, s]) => ({ id, ...s }))
      .sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0));
  },
};

const POLL_MS = 6000;

/** 1つの大会の最新データを保持し、変更があれば購読者に通知する */
export class LiveTournament {
  constructor(tid, code) {
    this.tid = tid;
    this.code = code;
    this.state = null;
    this.version = null;
    this.lastSync = null;
    this.error = null;
    this.listeners = new Set();
    this.timer = null;
    this.onVis = () => { if (document.visibilityState === 'visible') this.refresh(); };
  }

  get session() { return sessions.get(this.tid) ?? {}; }
  get adminPass() { return this.session.adminPass ?? null; }
  /** 主催者としてログイン中で、サーバーも主催者と認めている */
  get isAdmin() { return !!this.adminPass && this.state?.role === 'admin'; }
  /** 読み込みに使う鍵：主催者なら全データが見えるパスフレーズ、参加者は合言葉 */
  get readCode() { return this.adminPass || this.code; }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() { for (const fn of this.listeners) fn(this); }

  get cacheKey() { return `mj-cache-${this.tid}`; }

  async load() {
    const usedPass = this.adminPass;
    try {
      this.state = await api.getState(this.tid, this.readCode);
    } catch (e) {
      // パスフレーズが変更された等で主催者ログインが無効になったら、参加者として読み直す
      // （この端末自身がパスフレーズを変えた直後なら、新しいパスフレーズで読み直す）
      if (e.code === '28P01' && usedPass) {
        if (this.adminPass === usedPass) sessions.set(this.tid, { adminPass: null });
        this.state = await api.getState(this.tid, this.readCode);
      } else if ((e.code === 'network' || e.code === 'server') && !this.state) {
        // 圏外で開いたときは、前回この端末に保存した内容で動かす（入力は送信待ちに入る）
        let cached = null;
        try { cached = JSON.parse(localStorage.getItem(this.cacheKey)); } catch { /* なし */ }
        if (!cached) throw e;
        this.state = cached;
        this.version = cached.tournament.version;
        this.error = e;
        this.emit();
        return this.state;
      } else {
        throw e;
      }
    }
    try { localStorage.setItem(this.cacheKey, JSON.stringify(this.state)); } catch { /* 容量不足 */ }
    this.version = this.state.tournament.version;
    this.lastSync = Date.now();
    this.error = null;
    sessions.set(this.tid, { code: this.code, name: this.state.tournament.name, heldOn: this.state.tournament.held_on });
    this.emit();
    return this.state;
  }

  async refresh(force = false) {
    const usedPass = this.adminPass;
    try {
      if (!force && this.state) {
        const v = await api.getVersion(this.tid, this.readCode);
        this.lastSync = Date.now();
        if (v === this.version) {
          if (this.error) { this.error = null; this.emit(); }
          return;
        }
      }
      await this.load();
    } catch (e) {
      // 主催者パスフレーズが別の端末で変更された → 参加者として読み直す
      // ただし、確認中にこの端末でパスフレーズが変わった場合は、ログインを外さない
      if (e.code === '28P01' && usedPass) {
        if (this.adminPass === usedPass) sessions.set(this.tid, { adminPass: null });
        try { await this.load(); return; } catch (e2) { e = e2; }
      }
      this.error = e;
      this.emit();
    }
  }

  /** 送信待ちの対局も含めた一覧（入力画面で「入力済みの卓・人」を判断するため） */
  get viewGames() {
    const games = this.state?.games ?? [];
    const ids = new Set(games.map((g) => g.id));
    // 送信待ちと、送ったばかりでまだ最新データに反映されていない対局も含める（表示がちらつかないように）
    const local = [...outbox.items(this.tid), ...outbox.recent(this.tid)];
    const pending = local.filter((x) => x.kind === 'game' && !ids.has(x.id)).map((x) => ({
      id: x.id, round_label: x.args.round, table_label: x.args.table, created_at: new Date(x.queuedAt ?? x.sentAt).toISOString(),
      results: x.args.results.map((r) => ({ player_id: r.player_id })), pending: true,
    }));
    return [...games, ...pending];
  }

  /** 送信待ちのチップ（playerId → 枚数） */
  get pendingChips() {
    const m = new Map();
    for (const x of outbox.items(this.tid)) if (x.kind === 'chips') for (const e of x.args.entries) m.set(e.player_id, e.count);
    return m;
  }

  start() {
    this.stop();
    this.unsubOutbox = outbox.subscribe(() => { this.emit(); this.refresh(); });
    outbox.flush();
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') this.refresh();
    }, POLL_MS);
    document.addEventListener('visibilitychange', this.onVis);
  }

  stop() {
    this.unsubOutbox?.();
    this.unsubOutbox = null;
    clearInterval(this.timer);
    this.timer = null;
    document.removeEventListener('visibilitychange', this.onVis);
  }

  async setAdmin(pass) {
    sessions.set(this.tid, { adminPass: pass || null });
    await this.load();
  }

  playerName(id) {
    return this.state?.players.find((p) => p.id === id)?.name ?? '（削除された参加者）';
  }
}
