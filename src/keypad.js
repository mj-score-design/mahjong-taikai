// 牌のテンキー（対局入力・チップ入力で共用）
import { h } from './ui.js';

/**
 * 7 8 9 ⌫
 * 4 5 6 −
 * 1 2 3 [決定]
 * C  0
 */
export function keypad({ onDigit, onBack, onMinus, onClear, onGo, compact = false }) {
  const key = (label, fn, cls = '', aria) => h('button', {
    type: 'button', class: 'key ' + cls, 'aria-label': aria ?? label,
    onclick: (e) => { e.preventDefault(); fn(); },
  }, label);
  const minus = key('−', onMinus, 'minus-key', 'マイナス');
  const go = key('次へ', onGo, 'go', '次へ');
  // チップ用の小さな配列：1〜5 − / 6〜0 ⌫ / 次の人
  const el = compact ? h('div', { class: 'keypad compact', role: 'group', 'aria-label': '数字キー' },
    ...['1', '2', '3', '4', '5'].map((d) => key(d, () => onDigit(d))), minus,
    ...['6', '7', '8', '9', '0'].map((d) => key(d, () => onDigit(d))), key('⌫', onBack, 'fn', '1文字消す'),
    go,
  ) : h('div', { class: 'keypad', role: 'group', 'aria-label': '数字キー' },
    key('7', () => onDigit('7')), key('8', () => onDigit('8')), key('9', () => onDigit('9')), key('⌫', onBack, 'fn', '1文字消す'),
    key('4', () => onDigit('4')), key('5', () => onDigit('5')), key('6', () => onDigit('6')), minus,
    key('1', () => onDigit('1')), key('2', () => onDigit('2')), key('3', () => onDigit('3')), go,
    key('C', onClear, 'fn', 'クリア'), key('0', () => onDigit('0'), 'wide'),
  );
  return {
    el,
    update({ goLabel, minusOn }) {
      if (goLabel !== undefined) { go.textContent = goLabel; go.setAttribute('aria-label', goLabel); }
      if (minusOn !== undefined) minus.setAttribute('aria-pressed', String(!!minusOn));
    },
  };
}

/** パソコンのキーボードでもテンキー操作できるようにする */
export function bindKeys(handlers) {
  const onKey = (e) => {
    if (document.querySelector('.sheet-backdrop')) return;
    if (e.target.closest?.('input, textarea')) return;
    if (/^[0-9]$/.test(e.key)) handlers.onDigit(e.key);
    else if (e.key === 'Backspace') handlers.onBack();
    else if (e.key === '-') handlers.onMinus();
    else if (e.key === 'Enter') handlers.onGo();
    else return;
    e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
