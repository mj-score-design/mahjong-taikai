// 各記事ページの og:image を読み取り、data/items.json の image に書き込む。
// 使い方: node scripts/fetch-og-images.mjs
// 取得に失敗した記事は、これまでの image をそのまま残す。
import { readFile, writeFile } from 'node:fs/promises';

const FILE = new URL('../data/items.json', import.meta.url);
const TIMEOUT_MS = 20000;
const UA = 'Mozilla/5.0 (compatible; kitty-collab-og-fetcher/1.0)';

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// <meta property="og:image" content="..."> を探す（属性の順番が逆でも可）。
// 見つからなければ twitter:image を使う。
export function findOgImage(html, pageUrl) {
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  const pick = (names) => {
    for (const name of names) {
      for (const tag of metas) {
        const key = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i);
        if (!key || key[1].toLowerCase() !== name) continue;
        const content = tag.match(/\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i);
        const value = content && (content[1] ?? content[2]);
        if (value && value.trim()) return value.trim();
      }
    }
    return '';
  };
  const raw = pick(['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);
  if (!raw) return '';
  try {
    const abs = new URL(decodeEntities(raw), pageUrl);
    if (abs.protocol === 'http:') abs.protocol = 'https:'; // GitHub Pages は https なので
    return abs.protocol === 'https:' ? abs.href : '';
  } catch {
    return '';
  }
}

async function fetchPage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'ja,en;q=0.8' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { html: await res.text(), finalUrl: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const data = JSON.parse(await readFile(FILE, 'utf8'));
  let changed = 0;
  let failed = 0;

  for (const item of data.items) {
    try {
      const { html, finalUrl } = await fetchPage(item.url);
      const image = findOgImage(html, finalUrl);
      if (!image) {
        failed++;
        console.log(`-  og:image なし  ${item.brand}  ${item.url}`);
        continue;
      }
      if (image !== item.image) {
        item.image = image;
        changed++;
        console.log(`✓  更新  ${item.brand}  ${image}`);
      } else {
        console.log(`=  変更なし  ${item.brand}`);
      }
    } catch (e) {
      failed++;
      console.log(`×  取得失敗（${e.message}）  ${item.brand}  ${item.url}`);
    }
  }

  if (changed) {
    const t = new Date();
    data.updatedAt = new Date(t.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10); // 日本時間の日付
    await writeFile(FILE, JSON.stringify(data, null, 2) + '\n');
  }
  console.log(`\n更新 ${changed}件 / 取得できず ${failed}件 / 全 ${data.items.length}件`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
