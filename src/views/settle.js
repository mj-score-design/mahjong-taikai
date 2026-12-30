// 精算（主催者のみ）：レートを選び、場代を入れると精算一覧を出す
import { h, add, mount, signClass, copyText, toast } from '../ui.js';
import { computeStandings, computeSettlement, SETTLE_RATES, fmtPt, fmtYen } from '../calc.js';

const KEY = (tid) => `mj-settle-${tid}`;
function load(tid) {
  try { return JSON.parse(localStorage.getItem(KEY(tid))) || {}; } catch { return {}; }
}
function save(tid, v) {
  try { localStorage.setItem(KEY(tid), JSON.stringify(v)); } catch { /* 保存できなくても計算は続ける */ }
}

export function SettleView(root, lv) {
  const saved = load(lv.tid);
  let rate = SETTLE_RATES.find((r) => r.key === saved.rate) ?? null;
  let fee = Number.isFinite(saved.fee) ? saved.fee : 0;

  const rateBox = h('div', { class: 'settle-rates', role: 'group', 'aria-label': 'レート' });
  const feeIn = h('input', {
    class: 'input num', id: 'venue-fee', inputmode: 'numeric', autocomplete: 'off', placeholder: '0',
    value: fee ? String(fee) : '',
    oninput: () => {
      const digits = feeIn.value.replace(/[^0-9]/g, '').slice(0, 8);
      if (digits !== feeIn.value) feeIn.value = digits;
      fee = Number(digits) || 0;
      save(lv.tid, { rate: rate?.key, fee });
      renderList();
    },
  });
  const feeNote = h('p', { class: 'hint settle-feenote' });
  const listBox = h('div');
  add(root,
    h('a', { class: 'back-link', href: `#/t/${lv.tid}/rank` }, '‹ 順位表に戻る'),
    h('h2', { class: 'settle-h' }, 'レート'), rateBox,
    h('label', { class: 'field', for: 'venue-fee' }, h('span', null, '場代の合計（円）'),
      h('div', { class: 'settle-fee' }, feeIn, h('span', { class: 'unit' }, '円'))),
    feeNote, listBox);

  function renderRates() {
    mount(rateBox, SETTLE_RATES.map((r) => h('button', {
      type: 'button', class: 'settle-rate', 'aria-pressed': String(rate === r),
      onclick: () => { rate = r; save(lv.tid, { rate: r.key, fee }); renderRates(); renderList(); },
    }, h('b', null, r.label), h('small', null, `1pt＝${r.yen}円`))));
  }

  function renderList() {
    const st = computeStandings(lv.state);
    const s = computeSettlement(st, { yenPerPt: rate?.yen ?? 0, venueFee: fee });
    feeNote.textContent = s.count
      ? (s.fee ? `${s.fee.toLocaleString('ja-JP')}円 ÷ ${s.count}人 ＝ 1人 ${s.feeEach.toLocaleString('ja-JP')}円` +
        (s.surplus ? `（端数で ${s.surplus}円 多く集まります）` : '') : '場代がなければ 0 のままで大丈夫です。')
      : '';
    if (!s.count) {
      mount(listBox, h('div', { class: 'empty' }, h('p', null, 'まだ対局がありません。')));
      return;
    }
    if (!rate) {
      mount(listBox, h('p', { class: 'settle-pick' }, 'レートを選ぶと精算一覧が出ます。'));
      return;
    }
    const chipsMissing = st.some((x) => x.games > 0 && !x.hasChip) && st.some((x) => x.hasChip);
    mount(listBox,
      chipsMissing ? h('p', { class: 'notice wait' }, 'チップ未入力の人がいます（0枚として計算）。') : null,
      h('div', { class: 'settle-sum' },
        h('div', null, h('small', null, '勝敗の合計'), h('b', { class: 'num' }, fmtYen(s.sumWin))),
        h('div', null, h('small', null, '場代'), h('b', { class: 'num' }, `${(s.feeEach * s.count).toLocaleString('ja-JP')}円`)),
        h('div', null, h('small', null, '1人あたり'), h('b', { class: 'num' }, `${s.feeEach.toLocaleString('ja-JP')}円`))),
      h('div', { class: 'settle-list' },
        s.rows.map((r) => h('div', { class: 'strow' },
          h('span', { class: 'rk' }, String(r.rank)),
          h('span', { class: 'nm' }, h('b', null, r.name),
            h('small', null,
              h('span', { class: signClass(r.total) }, `${fmtPt(r.total)}pt`), ' → ',
              h('span', { class: 'win ' + signClass(r.winYen) }, fmtYen(r.winYen)),
              r.feeYen ? h('span', { class: 'fee' }, `場代 -${r.feeYen.toLocaleString('ja-JP')}円`) : null)),
          h('span', { class: 'net ' + signClass(r.netYen) },
            h('small', null, r.netYen > 0 ? '受け取り' : r.netYen < 0 ? '支払い' : '±0'),
            h('b', { class: 'num' }, fmtYen(Math.abs(r.netYen), { sign: false })))))),
      h('p', { class: 'hint' }, '精算＝合計pt（チップ込み）×レート − 場代の頭割り。チップ込みのptなので、チップのお金も含まれます。'),
      h('button', {
        class: 'btn primary block', onclick: async () => {
          const t = lv.state.tournament;
          const lines = [`${t.name} 精算（${rate.label}・1pt＝${rate.yen}円）`,
            s.fee ? `場代 ${s.fee.toLocaleString('ja-JP')}円 ÷ ${s.count}人 ＝ 1人 ${s.feeEach.toLocaleString('ja-JP')}円` : '場代なし',
            ...s.rows.map((r) => `${r.rank}位 ${r.name} ${fmtYen(r.netYen)}`)];
          if (await copyText(lines.join('\n'))) toast('精算一覧をコピーしました');
        },
      }, '精算一覧をコピー'));
  }

  renderRates();
  renderList();
  return { update: renderList };
}
