// トップページの飾り：牌の裏・五筒・赤五筒・牌の裏（SVGを組み立てる。外部画像なし）
const NS = 'http://www.w3.org/2000/svg';

function el(name, attrs) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

// 筒子の丸（外の輪・内の輪・中心）
function pin(g, cx, cy, color) {
  g.appendChild(el('circle', { cx, cy, r: 4.6, fill: 'none', stroke: color, 'stroke-width': 1.5 }));
  g.appendChild(el('circle', { cx, cy, r: 2.6, fill: 'none', stroke: color, 'stroke-width': 0.9 }));
  g.appendChild(el('circle', { cx, cy, r: 1.1, fill: color }));
}

/** kind: 'back' | 'pin5' | 'pin5red' */
export function tileSvg(kind) {
  const svg = el('svg', { viewBox: '0 0 30 41', width: 34, height: 46, 'aria-hidden': 'true' });
  // 厚み（下に見える部分）
  svg.appendChild(el('rect', { x: 0.5, y: 3.5, width: 29, height: 37, rx: 4.5, fill: kind === 'back' ? '#0f6a47' : '#1b8c5f' }));
  if (kind === 'back') {
    svg.appendChild(el('rect', { x: 0.5, y: 0.5, width: 29, height: 36, rx: 4.5, fill: '#1f9466', stroke: '#167a52', 'stroke-width': 1 }));
    svg.appendChild(el('rect', { x: 3, y: 3, width: 24, height: 31, rx: 3, fill: 'none', stroke: '#3fb383', 'stroke-width': 0.8, opacity: 0.7 }));
    return svg;
  }
  svg.appendChild(el('rect', { x: 0.5, y: 0.5, width: 29, height: 36, rx: 4.5, fill: '#fbf7ee', stroke: '#e2d8bf', 'stroke-width': 1 }));
  const g = el('g', {});
  const red = '#d23b2c', blue = '#1f5fa8', green = '#1d7a4c';
  const c = kind === 'pin5red'
    ? [red, red, red, red, red]
    : [blue, green, green, blue, red]; // 左上・右上・左下・右下・中央
  pin(g, 9.2, 9.4, c[0]);
  pin(g, 20.8, 9.4, c[1]);
  pin(g, 9.2, 27.4, c[2]);
  pin(g, 20.8, 27.4, c[3]);
  pin(g, 15, 18.4, c[4]);
  svg.appendChild(g);
  return svg;
}
