// 画面の切り替え（#/ から始まるURL）と共通の枠
import { h, mount, icon, toastError } from './ui.js';
import { isDemo } from './api.js';
import { go, parseHash, ensureAdmin } from './nav.js';
import { sessions, LiveTournament } from './store.js';
import { outbox } from './outbox.js';
import { HomeView, CreateView, JoinView } from './views/home.js';
import { RankView } from './views/rank.js';
import { InputView } from './views/input.js';
import { ChipsView } from './views/chips.js';
import { HistoryView } from './views/history.js';
import { MenuView, SetupView } from './views/menu.js';
import { SettleView } from './views/settle.js';

const app = document.getElementById('app');
let live = null;
let current = null; // { key, view, unsub }

// 主催者は全画面、参加者は「点数入力」と「チップ入力」だけ
const ADMIN_TABS = [
  ['rank', '順位', 'rank'],
  ['input', '点数入力', 'input'],
  ['chips', 'チップ', 'chip'],
  ['history', '履歴', 'history'],
  ['menu', '管理', 'menu'],
];
const PLAYER_TABS = [
  ['input', '点数入力', 'input'],
  ['chips', 'チップ入力', 'chip'],
];
const PLAYER_VIEWS = new Set(['input', 'chips']);

function destroyCurrent() {
  current?.view?.destroy?.();
  current?.unsub?.();
  current = null;
}

function appbar({ title, sub, back, lv }) {
  return h('header', { class: 'appbar' },
    back ? h('button', { class: 'back', 'aria-label': '戻る', onclick: () => go(back) }, '‹') : null,
    h('h1', null, h('span', null, title), sub ? h('small', null, sub) : null),
    isDemo ? h('span', { class: 'badge-demo' }, 'お試し') : null,
    pendingBadge(lv),
    lv ? h('span', { class: 'live-dot' + (lv.error ? ' stale' : ''), title: lv.error ? '更新できていません' : '自動更新中' }) : null,
    lv ? h('button', {
      class: 'role' + (lv.isAdmin ? ' on' : ''),
      'aria-label': lv.isAdmin ? '主催者としてログイン中（管理画面へ）' : '主催者ログイン',
      onclick: async () => {
        if (lv.isAdmin) { go(`/t/${lv.tid}/menu`); return; }
        if (await ensureAdmin(lv)) go(`/t/${lv.tid}/rank`);
      },
    }, lv.isAdmin ? '主催者' : '主催者ログイン') : null,
  );
}

function pendingBadge(lv) {
  if (!lv) return null;
  const items = outbox.items(lv.tid);
  if (!items.length) return null;
  const failed = items.some((x) => x.status === 'failed');
  return h('span', { class: 'pending' + (failed ? ' ng' : ''), role: 'status' }, failed ? '送信エラー' : `未送信 ${items.length}件`);
}

function tabbar(tid, active, isAdmin) {
  const tabs = isAdmin ? ADMIN_TABS : PLAYER_TABS;
  return h('nav', { class: 'tabbar' + (isAdmin ? '' : ' two'), 'aria-label': '画面切り替え' },
    tabs.map(([key, label, ic]) =>
      h('a', { href: `#/t/${tid}/${key}`, 'aria-current': key === active ? 'page' : null }, icon(ic), label)),
  );
}

function renderSimple(key, title, View, opts = {}) {
  destroyCurrent();
  if (live) { live.stop(); live = null; }
  const main = h('main', { class: 'no-tabs' });
  mount(app, appbar({ title, back: opts.back }), main);
  current = { key, view: View(main, opts) };
  window.scrollTo(0, 0);
}

async function renderTournament(tid, sub, query) {
  // 合言葉：URLの ?k= → 端末の記憶 の順
  const k = query.get('k');
  if (k) {
    sessions.set(tid, { code: k });
    query.delete('k');
    const rest = query.toString();
    history.replaceState(null, '', `#/t/${tid}${sub ? '/' + sub : ''}${rest ? '?' + rest : ''}`);
  }
  const code = sessions.get(tid)?.code;
  if (!code) {
    renderSimple('join:' + tid, '大会に参加', JoinView, { tid });
    return;
  }

  if (!live || live.tid !== tid || live.code !== code) {
    live?.stop();
    live = new LiveTournament(tid, code);
    destroyCurrent();
    mount(app, appbar({ title: '読み込み中…' }), h('main', null, h('p', { class: 'empty' }, '大会データを読み込んでいます')));
    try {
      await live.load();
    } catch (e) {
      const lv = live;
      live = null;
      if (e.code === '28P01' || (e.code === 'MJ404' || e.code === 'P0002')) {
        const gone = e.code !== '28P01';
        sessions.set(tid, { code: null });
        renderSimple('join:' + tid, gone ? '大会が見つかりません' : '大会に参加', JoinView, { tid, error: e.message, gone });
      } else {
        mount(app, appbar({ title: '読み込めませんでした', back: '/' }),
          h('main', { class: 'no-tabs' }, h('div', { class: 'empty' }, h('p', null, e.message),
            h('button', { class: 'btn primary', onclick: () => route() }, 'もう一度読み込む'))));
      }
      lv?.stop();
      return;
    }
    live.start();
  }

  const lv = live;
  const admin = lv.isAdmin;
  sub = sub || (admin ? 'rank' : 'input');
  if (!admin && !PLAYER_VIEWS.has(sub)) {
    // 参加者は順位・履歴・管理を見られない
    history.replaceState(null, '', `#/t/${tid}/input`);
    sub = 'input';
  }
  const views = { rank: RankView, input: InputView, chips: ChipsView, history: HistoryView, menu: MenuView, setup: SetupView, settle: SettleView };
  const View = views[sub] ?? InputView;
  const key = `t:${tid}:${sub}:${admin}:${query.toString()}`;
  if (current?.key === key) return;
  destroyCurrent();

  const t = lv.state.tournament;
  let bar = appbar({ title: t.name, sub: t.held_on ? t.held_on.replaceAll('-', '/') : null, lv });
  const main = h('main');
  const showTabs = sub !== 'setup';
  if (!showTabs) main.classList.add('no-tabs');
  mount(app, bar, main, showTabs ? tabbar(tid, sub === 'settle' ? 'rank' : sub, admin) : null);
  const view = View(main, lv, query);
  const unsub = lv.subscribe(() => {
    // 開いている間に大会が削除された・合言葉が変わった
    if (lv.error && ((lv.error.code === 'MJ404' || lv.error.code === 'P0002') || (lv.error.code === '28P01' && !lv.adminPass))) {
      const msg = (lv.error.code === 'MJ404' || lv.error.code === 'P0002') ? 'この大会は削除されました' : '合言葉が変更されました。主催者から新しい招待URLをもらってください';
      destroyCurrent();
      lv.stop();
      live = null;
      const gone = lv.error.code !== '28P01';
      sessions.set(lv.tid, { code: null });
      renderSimple('join:' + lv.tid, gone ? '大会が見つかりません' : '大会に参加', JoinView, { tid: lv.tid, error: msg, gone });
      return;
    }
    // 主催者ログイン／解除で見られる画面が変わったら作り直す
    if (lv.isAdmin !== admin) { route(); return; }
    // 枠（主催者バッジ・更新ランプ・大会名）だけ差し替え、本体はビューに任せる
    const t2 = lv.state.tournament;
    const next = appbar({ title: t2.name, sub: t2.held_on ? t2.held_on.replaceAll('-', '/') : null, lv });
    bar.replaceWith(next);
    bar = next;
    view?.update?.();
  });
  current = { key, view, unsub };
  window.scrollTo(0, 0);
  // 画面を切り替えたら、すぐに最新か確認する（6秒ごとの自動更新を待たない）
  lv.refresh();
}

export function route() {
  const { parts, query } = parseHash();
  // 前の画面のトーストは消す（画面遷移の直前に出したものは残す）
  document.querySelectorAll('.toast').forEach((t) => { if (Date.now() - Number(t.dataset.t || 0) > 800) t.remove(); });
  if (parts[0] === 't' && parts[1]) {
    renderTournament(parts[1], parts[2], query).catch(toastError);
  } else if (parts[0] === 'new') {
    renderSimple('new', '大会を作成', CreateView, { back: '/' });
  } else if (parts[0] === 'join') {
    renderSimple('join', '大会に参加', JoinView, { back: '/' });
  } else {
    renderSimple('home', '麻雀大会スコア', HomeView);
  }
}

window.addEventListener('hashchange', route);
route();

// 圏外でも画面を開けるように（対応ブラウザのみ）
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
