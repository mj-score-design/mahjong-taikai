// ルール入力フォーム（大会作成・大会設定で共用）
import { h, mount, signClass } from '../ui.js';
import { RULE_PRESETS, DEFAULT_RULES, computeGame, normalizeRules, okaPt, fmtPt, fmtScore } from '../calc.js';

export function rulesForm(initial = DEFAULT_RULES, { lockStart = false } = {}) {
  const r0 = normalizeRules(initial);
  const num = (value, attrs = {}) => h('input', { class: 'input num', type: 'text', inputmode: 'decimal', value: String(value), autocomplete: 'off', ...attrs });
  const start = num(r0.startPoints, { inputmode: 'numeric', disabled: lockStart });
  const ret = num(r0.returnPoints, { inputmode: 'numeric' });
  const uma = r0.uma.map((u) => num(u, { inputmode: 'text' }));
  const oka = h('input', { type: 'checkbox', checked: r0.oka });
  const chip = num(r0.chipPt);
  const okaInfo = h('span', { class: 'muted small' });
  const example = h('div', { class: 'example' });
  const err = h('p', { class: 'error-text' });

  // よく使うルール：押すと選択中の見た目になり、変わった欄が一瞬光る
  const presetButtons = RULE_PRESETS.map((p) => h('button', {
    type: 'button', class: 'preset', 'aria-pressed': 'false',
    onclick: (e) => {
      const before = [start, ret, ...uma].map((el) => el.value);
      if (!lockStart) start.value = p.rules.startPoints;
      ret.value = p.rules.returnPoints;
      p.rules.uma.forEach((u, i) => { uma[i].value = u; });
      oka.checked = p.rules.oka;
      [start, ret, ...uma].forEach((el, i) => { if (el.value !== before[i]) flash(el); });
      flash(e.currentTarget);
      try { navigator.vibrate?.(12); } catch { /* 振動できない端末 */ }
      refresh();
    },
  }, h('span', { class: 'p-sub' }, 'ウマ'), h('span', { class: 'p-uma' }, p.uma), h('span', { class: 'p-sub' }, p.sub), h('span', { class: 'p-check', 'aria-hidden': 'true' }, '✓')));
  const presetChips = h('div', { class: 'presets', role: 'group', 'aria-label': 'よく使うルール' }, presetButtons);
  const flash = (el) => { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); };
  function markPreset(r) {
    RULE_PRESETS.forEach((p, i) => {
      const same = p.rules.startPoints === r.startPoints && p.rules.returnPoints === r.returnPoints
        && p.rules.oka === r.oka && p.rules.uma.every((u, k) => u === r.uma[k]);
      presetButtons[i].setAttribute('aria-pressed', String(same));
    });
  }

  function read() {
    const toNum = (el) => Number(String(el.value).normalize('NFKC').replace(/[,，\s]/g, '').replace(/[−ー–]/g, '-'));
    return {
      startPoints: toNum(start),
      returnPoints: toNum(ret),
      uma: uma.map(toNum),
      oka: oka.checked,
      chipPt: toNum(chip),
    };
  }

  function check(r) {
    if (!Number.isInteger(r.startPoints) || r.startPoints < 1000 || r.startPoints % 100) return '持ち点は100点単位の数値で入力してください';
    if (!Number.isInteger(r.returnPoints) || r.returnPoints < 1000 || r.returnPoints % 100) return '返し点は100点単位の数値で入力してください';
    if (r.uma.some((u) => !Number.isFinite(u))) return 'ウマは数値で入力してください';
    if (!Number.isFinite(r.chipPt) || r.chipPt < 0) return 'チップ単価は0以上の数値で入力してください';
    return null;
  }

  function refresh() {
    const r = read();
    markPreset(r);
    const msg = check(r);
    err.textContent = msg ?? '';
    okaInfo.textContent = r.oka ? `オカ ${fmtPt(okaPt(r))}pt（トップが受け取る）` : 'オカなし';
    if (msg) { mount(example); return; }
    const sp = r.startPoints;
    const scores = [sp + 17000, sp + 6000, sp - 7000, sp - 16000];
    const res = computeGame(scores.map((score, i) => ({ playerId: i, score })), r);
    const sum = res.reduce((a, x) => a + x.pt, 0);
    mount(example,
      h('p', { class: 'muted' }, '計算例'),
      h('table', null, h('tbody', null,
        res.map((x) => h('tr', null,
          h('td', null, `${x.rank}位`),
          h('td', null, fmtScore(x.score) + '点'),
          h('td', { class: signClass(x.pt) }, fmtPt(x.pt) + 'pt'))),
        h('tr', null, h('td', null, '4人合計'), h('td'), h('td', null, fmtPt(sum) + 'pt')),
      )),
      Math.abs(sum) > 1e-6 ? h('p', { class: 'hint' }, '4人合計が0になりません。返し点とオカの設定を確認してください（意図どおりならそのままで構いません）。') : null,
    );
  }

  const el = h('div', { class: 'stack', oninput: refresh, onchange: refresh },
    h('div', null, h('div', { class: 'hint', style: { marginBottom: '6px' } }, 'よく使うルールから選ぶ'), presetChips),
    h('div', { class: 'row' },
      h('label', { class: 'field grow' }, h('span', null, '持ち点（原点）'), start),
      h('label', { class: 'field grow' }, h('span', null, '返し点'), ret)),
    lockStart ? h('p', { class: 'hint' }, '対局が登録済みのため、持ち点は変更できません。') : null,
    h('div', null,
      h('div', { class: 'hint', style: { marginBottom: '4px' } }, 'ウマ（pt）'),
      h('div', { class: 'uma-grid' }, uma.map((u, i) => h('label', { class: 'field' }, h('span', null, `${i + 1}位`), u)))),
    h('label', { class: 'toggle' }, oka, h('span', { style: { whiteSpace: 'nowrap', fontWeight: 700 } }, 'オカあり'), okaInfo),
    h('label', { class: 'field' }, h('span', null, 'チップ1枚あたりのpt'), chip),
    err,
    example,
  );
  refresh();
  return {
    el,
    /** 入力値を返す。不正ならエラーを投げる */
    value() {
      const r = read();
      const msg = check(r);
      if (msg) throw new Error(msg);
      return r;
    },
  };
}
