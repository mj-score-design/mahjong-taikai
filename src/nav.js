// 画面遷移と主催者ログインの共通処理
import { promptSheet, toast, toastError } from './ui.js';
import { api } from './api.js';

export function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { parts, query: new URLSearchParams(qs ?? '') };
}

export function go(path, { replace = false } = {}) {
  const url = '#' + path;
  if (replace) {
    history.replaceState(null, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = path;
  }
}

/** 主催者パスフレーズを確認（未ログインなら入力を求める）。成功すればパスを返す */
export async function ensureAdmin(lv) {
  if (lv.isAdmin) return lv.adminPass;
  const pass = await promptSheet({
    title: '主催者ログイン',
    label: '主催者パスフレーズ',
    type: 'password',
    ok: 'ログイン',
    hint: '修正・削除は主催者だけができます。',
  });
  if (!pass) return null;
  try {
    await api.verifyAdmin(lv.tid, pass);
    await lv.setAdmin(pass);
    toast('主催者としてログインしました');
    return pass;
  } catch (e) {
    toastError(e);
    return null;
  }
}

