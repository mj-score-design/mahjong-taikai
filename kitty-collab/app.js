'use strict';

// 発売日から何日まで表示するか
const KEEP_DAYS = 31;
const FAV_KEY = 'kitty-collab:favorites';

const listEl = document.getElementById('list');
const countEl = document.getElementById('count');
const emptyEl = document.getElementById('empty');
const updatedEl = document.getElementById('updated');
const buttons = [...document.querySelectorAll('.filters button')];

let items = [];
let filter = 'all';
let favs = loadFavs();

// ---------- 日付 ----------
function dayNumber(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}
function todayNumber() {
  const t = new Date();
  return Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / 86400000;
}
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
function formatDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const w = WEEK[new Date(y, m - 1, d).getDay()];
  const thisYear = new Date().getFullYear();
  return (y !== thisYear ? `${y}年` : '') + `${m}月${d}日（${w}）`;
}

// ---------- 気になる ----------
function loadFavs() {
  try {
    return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]'));
  } catch {
    return new Set();
  }
}
function saveFavs() {
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify([...favs]));
  } catch { /* プライベートモードなどで保存できないときは何もしない */ }
}

// ---------- 表示 ----------
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    node.append(c);
  }
  return node;
}

function noImage(photo, brand) {
  photo.classList.add('noimg');
  photo.replaceChildren(...photo.querySelectorAll('.badge'), el('div', { class: 'brand-big' }, brand));
}

function card(item, today) {
  const diff = dayNumber(item.date) - today; // プラスなら発売前
  const upcoming = diff > 0;
  const fav = favs.has(item.url);

  const photo = el('div', { class: 'photo' });
  const badge = upcoming
    ? el('span', { class: 'badge soon' }, diff === 1 ? '明日発売' : `発売まであと${diff}日`)
    : el('span', { class: 'badge now' }, diff === 0 ? '今日発売' : '発売中');
  photo.append(badge);

  if (item.image) {
    const img = el('img', {
      src: item.image,
      alt: `${item.brand}×ハローキティ`,
      loading: 'lazy',
      decoding: 'async',
      referrerpolicy: 'no-referrer',
    });
    img.addEventListener('error', () => noImage(photo, item.brand), { once: true });
    photo.prepend(img);
  } else {
    noImage(photo, item.brand);
  }

  const na = (text) => el('span', { class: 'na' }, text);
  const facts = el('dl', { class: 'facts' },
    el('dt', {}, '価格'), el('dd', {}, item.price || na('記事でご確認ください')),
    el('dt', {}, '販売'), el('dd', {}, item.place || na('記事でご確認ください')),
  );

  const tags = el('div', { class: 'tags' },
    el('span', { class: 'tag' }, item.category),
    item.region && item.region !== '日本' ? el('span', { class: 'tag' }, item.region) : null,
  );

  const body = el('div', { class: 'body' },
    el('p', { class: 'date' }, `${formatDate(item.date)} ${upcoming ? '発売予定' : '発売'}`),
    el('h2', { class: 'brand' }, item.brand),
    item.name ? el('p', { class: 'name' }, item.name) : null,
    item.description ? el('p', { class: 'desc' }, item.description) : null,
    facts,
    tags,
    el('p', { class: 'more' }, '記事を見る ›'),
  );

  const link = el('a', {
    class: 'card-link',
    href: item.url,
    target: '_blank',
    rel: 'noopener noreferrer',
  }, photo, body);

  const favBtn = el('button', {
    type: 'button',
    class: 'fav',
    'aria-pressed': String(fav),
    'aria-label': fav ? '気になるを外す' : '気になるに追加',
  }, fav ? '♥' : '♡');
  favBtn.addEventListener('click', () => {
    if (favs.has(item.url)) favs.delete(item.url);
    else favs.add(item.url);
    saveFavs();
    render();
  });

  return el('article', { class: 'card' + (upcoming ? ' upcoming' : '') }, link, favBtn);
}

function matches(item) {
  if (filter === 'all') return true;
  if (filter === 'fav') return favs.has(item.url);
  if (filter === 'korea') return item.region === '韓国';
  return item.category === filter;
}

function render() {
  const today = todayNumber();
  const visible = items
    .filter((it) => today - dayNumber(it.date) <= KEEP_DAYS)
    .filter(matches)
    .sort((a, b) => b.date.localeCompare(a.date));

  listEl.replaceChildren(...visible.map((it) => card(it, today)));

  const soon = visible.filter((it) => dayNumber(it.date) > today).length;
  countEl.textContent = visible.length
    ? `${visible.length}件` + (soon ? `（発売前 ${soon}件）` : '')
    : '';
  emptyEl.hidden = visible.length > 0;
  emptyEl.textContent = filter === 'fav'
    ? '♡ を押した商品がここに集まります'
    : 'いまはこの条件の新着がありません';
}

buttons.forEach((b) => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  render();
}));

fetch('data/items.json', { cache: 'no-cache' })
  .then((r) => {
    if (!r.ok) throw new Error(r.status);
    return r.json();
  })
  .then((data) => {
    items = (data.items || []).filter((it) => /^\d{4}-\d{2}-\d{2}$/.test(it.date) && it.url);
    if (data.updatedAt) updatedEl.textContent = `データ更新：${data.updatedAt}`;
    render();
  })
  .catch(() => {
    emptyEl.hidden = false;
    emptyEl.textContent = '読み込めませんでした。通信状態を確認して、もう一度開いてください。';
  });
