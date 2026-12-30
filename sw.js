// 圏外でもアプリの画面を開けるようにする（データの読み書きは対象外。入力は送信待ちキューが担当）
// 方針：まずネットから最新を取り、取れなければ端末に保存した画面を使う。
const CACHE = 'mj-shell-v2';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './assets/app.css', './assets/icon.svg',
  './src/main.js', './src/nav.js', './src/ui.js', './src/api.js', './src/errors.js', './src/mock.js',
  './src/config.js', './src/store.js', './src/calc.js', './src/outbox.js', './src/keypad.js', './src/qr.js', './src/tiles.js',
  './src/views/home.js', './src/views/rank.js', './src/views/input.js', './src/views/chips.js',
  './src/views/history.js', './src/views/menu.js', './src/views/rules-form.js', './src/views/settle.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // 自分のサイトの GET だけ扱う（Supabase への通信やフォントは素通し）
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: 'no-store' });
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    } catch {
      const cached = await caches.match(req, { ignoreSearch: true });
      if (cached) return cached;
      if (req.mode === 'navigate') return caches.match('./index.html');
      throw new Error('offline');
    }
  })());
});
