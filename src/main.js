// 画面の切り替え（#/ から始まるURL）と共通の枠
import { h, mount, icon, toastError } from './ui.js';
import { isDemo } from './api.js';
import { go, parseHash } from './nav.js';
import { sessions, LiveTournament } from './store.js';
import { HomeView, CreateView, JoinView } from './views/home.js';
import { WhoView } from './views/who.js';
import { RankView } from './views/rank.js';
import { InputView } from './views/input.js';
import { ChipsView } from './views/chips.js';
import { HistoryView } from './views/history.js';
import { MenuView, SetupView } from './views/menu.js';

const app = document.getElementById('app');
let live = null;
let current = null; // { key, view, unsub }

const TABS = [
  ['rank', '順位', 'rank'],
  ['input', '入力', 'input'],
  ['chips', 'チップ', 'chip'],
  ['history', '履歴', 'history'],
  ['menu', 'メニュー', 'menu'],
];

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
    lv?.isAdmin ? h('span', { class: 'badge-admin' }, '主催者') : null,
    lv ? h('span', { class: 'live-dot' + (lv.error ? ' stale' : ''), title: lv.error ? '更新できていません' : '自動更新中' }) : null,
  );
}

function tabbar(tid, active) {
  return h('nav', { class: 'tabbar', 'aria-label': '画面切り替え' },
    TABS.map(([key, label, ic]) =>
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
    history.replaceState(null, '', `#/t/${tid}/${sub || 'rank'}${rest ? '?' + rest : ''}`);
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
      if (e.code === '28P01' || e.code === 'P0002') {
        sessions.set(tid, { code: null });
        renderSimple('join:' + tid, '大会に参加', JoinView, { tid, error: e.message });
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
  const s = lv.session;
  if (!sub && !s.me && !s.skipMe) sub = 'who';
  sub = sub || 'rank';
  const views = { rank: RankView, input: InputView, chips: ChipsView, history: HistoryView, menu: MenuView, who: WhoView, setup: SetupView };
  const View = views[sub] ?? RankView;
  const key = `t:${tid}:${sub}:${query.toString()}`;
  if (current?.key === key) return;
  destroyCurrent();

  const t = lv.state.tournament;
  let bar = appbar({ title: t.name, sub: t.held_on ? t.held_on.replaceAll('-', '/') : null, lv });
  const main = h('main');
  const showTabs = sub !== 'who' && sub !== 'setup';
  if (!showTabs) main.classList.add('no-tabs');
  mount(app, bar, main, showTabs ? tabbar(tid, sub) : null);
  const view = View(main, lv, query);
  const unsub = lv.subscribe(() => {
    // 枠（主催者バッジ・更新ランプ・大会名）だけ差し替え、本体はビューに任せる
    const t2 = lv.state.tournament;
    const next = appbar({ title: t2.name, sub: t2.held_on ? t2.held_on.replaceAll('-', '/') : null, lv });
    bar.replaceWith(next);
    bar = next;
    view?.update?.();
  });
  current = { key, view, unsub };
  window.scrollTo(0, 0);
}

export function route() {
  const { parts, query } = parseHash();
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
