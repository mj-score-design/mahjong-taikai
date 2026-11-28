// 送信待ちキュー：入力はまず端末に保存し、送れたら消す。電波が戻ったら自動で再送。
// 対局は端末で決めたIDで送るので、同じものが2回届いても1件にしかならない。
// あわせて「登録直後の取り消し」に必要な情報（取り消し用の鍵）も端末に保存する。
import { api } from './api.js';

const QKEY = 'mj-outbox-v1';
const RKEY = 'mj-recent-v1';
export const UNDO_MS = 5 * 60 * 1000;

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) ?? []; } catch { return []; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 容量不足 */ } };

const listeners = new Set();
const notify = () => { for (const fn of listeners) fn(); };

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const x = [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
export function newToken() {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((v) => v.toString(16).padStart(2, '0')).join('');
}

const isTransient = (e) => e?.code === 'network' || e?.code === 'server';

export const outbox = {
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  /** 送信待ち（tid を指定するとその大会の分だけ） */
  items(tid) { return read(QKEY).filter((x) => !tid || x.tid === tid); },

  /** 送信できて、まだ取り消せる登録 */
  recent(tid) {
    const now = Date.now();
    const list = read(RKEY).filter((x) => now - x.sentAt < UNDO_MS);
    write(RKEY, list);
    return list.filter((x) => !tid || x.tid === tid);
  },

  /** キューに入れてすぐ送信を試す。戻り値：'sent' | 'queued' | 例外（入力内容のエラー） */
  async submit(item) {
    const q = read(QKEY);
    // 送信中は 'sending'：定期の再送と同時に二重に送らないため
    q.push({ ...item, status: 'sending', attempted: true, queuedAt: Date.now() });
    write(QKEY, q);
    notify();
    try {
      await send(item);
      done(item.id);
      return 'sent';
    } catch (e) {
      if (isTransient(e)) { update(item.id, { status: 'pending' }); return 'queued'; }
      // 入力内容のエラーは、キューから外して呼び出し元に返す（その場で直してもらう）
      remove(item.id);
      throw e;
    }
  },

  /** 送信できなかったものをもう一度送る */
  retry(id) {
    update(id, { status: 'pending', error: null });
    return this.flush();
  },

  /** 送信待ちを順に送る（電波が戻ったとき・定期的に） */
  async flush() {
    if (flushing) return;
    flushing = true;
    try {
      for (const item of read(QKEY).filter((x) => x.status === 'pending')) {
        try {
          update(item.id, { status: 'sending', attempted: true });
          await send(item);
          done(item.id);
        } catch (e) {
          if (isTransient(e)) { update(item.id, { status: 'pending' }); break; }
          update(item.id, { status: 'failed', error: e.message });
        }
      }
    } finally {
      flushing = false;
    }
  },

  /** 取り消し：未送信ならキューから外す。送信済みならサーバーで取り消す */
  async undo(id) {
    const queued = read(QKEY).find((x) => x.id === id);
    if (queued) {
      remove(id);
      // 一度でも送ろうとしたものは、返事が届かなかっただけでサーバーに届いている可能性がある。
      // 念のためサーバー側の取り消しも送っておく（届いていなければ何もしない）
      if (queued.attempted && (queued.kind === 'game' || queued.kind === 'chips')) {
        const job = { id: newId(), tid: queued.tid, code: queued.code, kind: queued.kind === 'game' ? 'undo-game' : 'undo-chips',
          token: queued.token, target: queued.id, label: `${queued.label}の取り消し`, status: 'pending', queuedAt: Date.now() };
        write(QKEY, [...read(QKEY), job]);
        notify();
        this.flush();
      }
      return;
    }
    const r = read(RKEY).find((x) => x.id === id);
    if (!r) throw new Error('取り消せる登録が見つかりません');
    if (r.kind === 'game') await api.undoGame(r.tid, r.code, r.id, r.token);
    else await api.undoChips(r.tid, r.code, r.token);
    write(RKEY, read(RKEY).filter((x) => x.id !== id));
    notify();
  },

  discard(id) { remove(id); },
};

let flushing = false;

// 送るときは、端末に記憶している最新の合言葉を使う（主催者が合言葉を変えた後に入り直した場合でも送れるように）
function currentCode(item) {
  try {
    const s = JSON.parse(localStorage.getItem('mj-sessions-v1'))?.[item.tid];
    return s?.code || item.code;
  } catch { return item.code; }
}

async function send(item) {
  const a = item.args;
  const code = currentCode(item);
  if (item.kind === 'game') {
    await api.addGame(item.tid, code, a.round, a.table, a.results, { gameId: item.id, undoToken: item.token });
  } else if (item.kind === 'chips') {
    await api.setChips(item.tid, code, a.entries, null, item.token);
  } else if (item.kind === 'undo-game') {
    await api.undoGame(item.tid, code, item.target, item.token);
  } else if (item.kind === 'undo-chips') {
    await api.undoChips(item.tid, code, item.token);
  }
}

function done(id) {
  const q = read(QKEY);
  const item = q.find((x) => x.id === id);
  write(QKEY, q.filter((x) => x.id !== id));
  if (item && (item.kind === 'game' || item.kind === 'chips')) {
    const recent = read(RKEY).filter((x) => Date.now() - x.sentAt < UNDO_MS);
    recent.push({ id: item.id, tid: item.tid, code: item.code, kind: item.kind, token: item.token, label: item.label, args: item.args, sentAt: Date.now() });
    write(RKEY, recent);
  }
  notify();
}
function remove(id) {
  write(QKEY, read(QKEY).filter((x) => x.id !== id));
  notify();
}
function update(id, patch) {
  write(QKEY, read(QKEY).map((x) => (x.id === id ? { ...x, ...patch } : x)));
  notify();
}

// 電波が戻ったら・画面に戻ったら・定期的に再送
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => outbox.flush());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') outbox.flush(); });
  setInterval(() => { if (read(QKEY).some((x) => x.status === 'pending')) outbox.flush(); }, 5000);
  // 送信中のまま画面が閉じられたものは、次に開いたとき送り直す
  write(QKEY, read(QKEY).map((x) => (x.status === 'sending' ? { ...x, status: 'pending' } : x)));
  window.addEventListener('storage', (e) => { if (e.key === QKEY || e.key === RKEY) notify(); });
}

/** 「あと3:12」 */
export function remainLabel(sentAt) {
  const ms = Math.max(0, UNDO_MS - (Date.now() - sentAt));
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
