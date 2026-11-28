// 端末内の記憶（合言葉・自分の名前・主催者ログイン）と、大会データの自動更新
import { api } from './api.js';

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
  get isAdmin() { return !!this.adminPass; }
  get me() { return this.session.me ?? null; }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() { for (const fn of this.listeners) fn(this); }

  async load() {
    this.state = await api.getState(this.tid, this.code);
    this.version = this.state.tournament.version;
    this.lastSync = Date.now();
    this.error = null;
    sessions.set(this.tid, { code: this.code, name: this.state.tournament.name, heldOn: this.state.tournament.held_on });
    this.emit();
    return this.state;
  }

  async refresh(force = false) {
    try {
      if (!force && this.state) {
        const v = await api.getVersion(this.tid, this.code);
        this.lastSync = Date.now();
        if (v === this.version) {
          if (this.error) { this.error = null; this.emit(); }
          return;
        }
      }
      await this.load();
    } catch (e) {
      this.error = e;
      this.emit();
    }
  }

  start() {
    this.stop();
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') this.refresh();
    }, POLL_MS);
    document.addEventListener('visibilitychange', this.onVis);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    document.removeEventListener('visibilitychange', this.onVis);
  }

  setMe(playerId) {
    sessions.set(this.tid, { me: playerId });
    this.emit();
  }
  setAdmin(pass) {
    sessions.set(this.tid, { adminPass: pass || null });
    this.emit();
  }

  playerName(id) {
    return this.state?.players.find((p) => p.id === id)?.name ?? '（削除された参加者）';
  }
}
