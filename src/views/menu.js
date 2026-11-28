// メニュー（招待・名簿・ルール・主催者）と、大会作成直後のセットアップ画面
import { h, add, mount, toast, toastError, confirmSheet, promptSheet, sheet, copyText } from '../ui.js';
import { api } from '../api.js';
import { sessions } from '../store.js';
import { go, ensureAdmin } from '../nav.js';
import { computeStandings, fmtPt, fmtAvgRank, okaPt, umaLabel, fmtScore } from '../calc.js';
import { rulesForm } from './rules-form.js';
import { qrSvgPath } from '../qr.js';

export function inviteUrl(lv) {
  return `${location.origin}${location.pathname}#/t/${lv.tid}?k=${encodeURIComponent(lv.code)}`;
}

function qrEl(text) {
  const { size, d } = qrSvgPath(text);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '招待URLのQRコード');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#13231a');
  svg.appendChild(path);
  return h('div', { class: 'qr' }, svg);
}

/** 会場で見せる用：画面いっぱいのQRコード */
function showQrFull(lv) {
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const el = h('div', { class: 'qr-full', role: 'dialog', 'aria-modal': 'true', onclick: close },
    h('h2', null, lv.state.tournament.name),
    qrEl(inviteUrl(lv)),
    h('p', { class: 'muted', style: { fontSize: '18px', margin: 0 } }, 'スマホのカメラで読み取ると、入力画面が開きます'),
    h('button', { class: 'btn', onclick: close }, '閉じる'));
  document.addEventListener('keydown', onKey);
  document.body.appendChild(el);
}

function inviteBox(lv) {
  const url = inviteUrl(lv);
  const name = lv.state.tournament.name;
  return h('div', { class: 'invite' },
    h('button', { type: 'button', style: { border: 0, background: 'none', padding: 0 }, onclick: () => showQrFull(lv), 'aria-label': 'QRコードを大きく表示' }, qrEl(url)),
    h('button', { class: 'btn primary block', onclick: () => showQrFull(lv) }, 'QRコードを大きく表示'),
    h('div', { class: 'row', style: { width: '100%' } },
      navigator.share ? h('button', { class: 'btn grow', onclick: () => navigator.share({ title: name, text: `${name}の入力用URLです。`, url }).catch(() => {}) }, 'LINEなどで送る') : null,
      h('button', { class: 'btn grow', onclick: async () => { if (await copyText(url)) toast('招待URLをコピーしました'); } }, 'URLをコピー')),
    h('div', { class: 'invite-url' }, url),
    h('p', { class: 'hint', style: { margin: 0, textAlign: 'center' } }, `参加者用の合言葉：${lv.code}　参加者は点数とチップの入力だけができます。`),
  );
}

/** 貼り付けた1行から、箇条書きの記号や「1.」「2)」などの番号だけを取り除く（名前の先頭の数字は残す） */
export function cleanListLine(line) {
  return String(line)
    .replace(/^\s*(?:[・•\-*＊－‐]|[0-9０-９]+\s*[.)、．）:：])\s*/, '')
    .trim();
}

function bulkAdd(lv, { onDone } = {}) {
  const ta = h('textarea', { class: 'input', placeholder: '山田太郎\n佐藤花子\n鈴木一郎\n…（1行に1人）' });
  const count = h('span', { class: 'muted small' });
  const updateCount = () => {
    const n = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).length;
    count.textContent = n ? `${n}名` : '';
  };
  ta.addEventListener('input', updateCount);
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'まとめて登録');
  return h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      const names = ta.value.split(/\r?\n/).map(cleanListLine).filter(Boolean);
      if (!names.length) { toast('名前を1行に1人ずつ入力してください'); return; }
      btn.disabled = true;
      try {
        const r = await api.addPlayers(lv.tid, lv.code, names);
        ta.value = '';
        updateCount();
        await lv.refresh(true);
        toast(`${r.added.length}名を登録しました` + (r.skipped.length ? `（${r.skipped.length}名は登録済み）` : ''));
        onDone?.();
      } catch (err) { toastError(err); } finally { btn.disabled = false; }
    },
  },
  h('label', { class: 'field' }, h('span', null, '名前を1行に1人ずつ（LINEやメモからの貼り付け可）'), ta),
  h('div', { class: 'row' }, h('span', { class: 'grow' }, count), btn));
}

function rulesSummary(r) {
  return h('dl', { class: 'kv' },
    h('dt', null, '持ち点'), h('dd', { class: 'num' }, fmtScore(r.startPoints) + '点'),
    h('dt', null, '返し点'), h('dd', { class: 'num' }, fmtScore(r.returnPoints) + '点'),
    h('dt', null, 'ウマ'), h('dd', { class: 'num' }, `${umaLabel(r.uma)}（${r.uma.map((u) => (u > 0 ? '+' : '') + u).join(' / ')}）`),
    h('dt', null, 'オカ'), h('dd', { class: 'num' }, r.oka ? `あり（トップ ${fmtPt(okaPt(r))}pt）` : 'なし'),
    h('dt', null, 'チップ'), h('dd', { class: 'num' }, `1枚 ${r.chipPt}pt`),
    h('dt', null, '同点'), h('dd', null, 'ウマ・オカを等分'),
  );
}

function csvOf(lv) {
  const rows = computeStandings(lv.state);
  // 表計算ソフトで数式として実行されないよう、= + - @ で始まる文字列には ' を付ける
  const esc = (v) => {
    let t = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t) && !/^[+-]?\d+(\.\d+)?$/.test(t)) t = "'" + t;
    return `"${t.replace(/"/g, '""')}"`;
  };
  const lines = [['順位', '名前', '合計pt', '素点ウマオカpt', 'チップ枚数', 'チップpt', '対局数', '平均着順', '1着', '2着', '3着', '4着']];
  for (const s of rows) {
    lines.push([s.rank, s.name, fmtPt(s.total), fmtPt(s.gamePt), s.hasChip ? s.chips : '', s.hasChip ? fmtPt(s.chipPt) : '', s.games, fmtAvgRank(s.avgRank), ...s.ranks]);
  }
  return '﻿' + lines.map((l) => l.map(esc).join(',')).join('\r\n');
}

export function MenuView(root, lv) {
  const box = h('div');
  add(root, box);
  function render() {
    const t = lv.state.tournament;
    const counts = new Map();
    for (const g of lv.state.games) for (const r of g.results) counts.set(r.player_id, (counts.get(r.player_id) ?? 0) + 1);
    const plist = lv.state.players.map((p) => h('div', { class: 'player-row' },
      h('span', { class: 'grow' }, p.name),
      h('span', { class: 'muted small num' }, `${counts.get(p.id) ?? 0}局`),
      h('button', { class: 'btn small', onclick: () => rename(p) }, '名前変更'),
      h('button', { class: 'btn small danger', onclick: () => removePlayer(p) }, '削除')));

    mount(box,
      h('h2', { style: { marginTop: '6px' } }, '参加者を招待'),
      h('div', { class: 'section' }, inviteBox(lv)),

      h('h2', null, `参加者名簿（${lv.state.players.length}名）`),
      h('div', { class: 'section' }, bulkAdd(lv)),
      lv.state.players.length ? h('div', null, plist) : null,

      h('h2', null, 'ルール'),
      h('div', { class: 'section' }, rulesSummary(t.rules)),

      h('h2', null, '大会の管理'),
      h('div', { class: 'menu-list' },
        h('button', { onclick: openSettings }, h('span', { class: 'grow' }, '大会設定・ルールを変更'), '›'),
        h('button', { onclick: logout }, h('span', { class: 'grow' }, 'この端末の主催者ログインを解除'), h('span', { class: 'muted small' }, '参加者画面に戻る')),
        h('button', { onclick: deleteTournament }, h('span', { class: 'grow', style: { color: 'var(--danger)' } }, '大会を削除'))),

      h('h2', null, 'そのほか'),
      h('div', { class: 'menu-list' },
        h('button', { onclick: downloadCsv }, h('span', { class: 'grow' }, '順位表をCSVで保存')),
        h('a', { href: '#/' }, h('span', { class: 'grow' }, 'ほかの大会を開く')),
        h('button', { onclick: forget }, h('span', { class: 'grow' }, 'この端末から大会を外す'))),
      h('p', { class: 'hint', style: { marginTop: '12px' } }, '外しても大会のデータは消えません。招待URLから再び開けます。'),
    );
  }

  async function logout() {
    if (!(await confirmSheet({ title: '主催者ログインを解除しますか？', body: 'この端末は参加者と同じ画面（点数とチップの入力のみ）になります。', ok: '解除する' }))) return;
    await lv.setAdmin(null);
    toast('主催者ログインを解除しました');
    go(`/t/${lv.tid}/input`);
  }

  async function rename(p) {
    const nm = await promptSheet({ title: '名前を変更', label: '新しい名前', value: p.name, ok: '変更する' });
    if (nm === null || nm.trim() === p.name) return;
    try {
      await api.adminRenamePlayer(lv.tid, lv.adminPass, p.id, nm);
      await lv.refresh(true);
      toast('名前を変更しました');
    } catch (e) { toastError(e); }
  }

  async function removePlayer(p) {
    if (!(await confirmSheet({ title: `${p.name}さんを名簿から削除しますか？`, body: '対局記録がある参加者は削除できません。チップの登録は一緒に消えます。', ok: '削除する', danger: true }))) return;
    try {
      await api.adminDeletePlayer(lv.tid, lv.adminPass, p.id);
      await lv.refresh(true);
      toast('削除しました');
    } catch (e) { toastError(e); }
  }

  function openSettings() {
    const t = lv.state.tournament;
    const name = h('input', { class: 'input', value: t.name, maxlength: 100 });
    const date = h('input', { class: 'input', type: 'date', value: t.held_on ?? '' });
    const rf = rulesForm(t.rules, { lockStart: lv.state.games.length > 0 });
    const newCode = h('input', { class: 'input', placeholder: '変更しない場合は空欄', autocomplete: 'off' });
    const newPass = h('input', { class: 'input', type: 'password', placeholder: '変更しない場合は空欄', autocomplete: 'new-password' });
    sheet((close) => h('form', {
      class: 'stack',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const rules = rf.value();
          if (lv.state.games.length && !(await confirmSheet({ title: 'ルールを変更しますか？', body: '登録済みの全対局のポイントが新しいルールで計算し直されます。', ok: '変更する' }))) return;
          await api.adminUpdateTournament(lv.tid, lv.adminPass, { name: name.value, heldOn: date.value, rules, newCode: newCode.value.trim() || null, newAdminPass: newPass.value || null });
          if (newCode.value.trim()) { sessions.set(lv.tid, { code: newCode.value.trim() }); lv.code = newCode.value.trim(); }
          if (newPass.value) lv.setAdmin(newPass.value);
          await lv.refresh(true);
          close();
          toast('大会設定を保存しました');
          render();
        } catch (err) { toastError(err); }
      },
    },
    h('h2', null, '大会設定'),
    h('label', { class: 'field' }, h('span', null, '大会名'), name),
    h('label', { class: 'field' }, h('span', null, '開催日'), date),
    h('h3', null, 'ルール'), rf.el,
    h('h3', null, '合言葉の変更'),
    h('label', { class: 'field' }, h('span', null, '新しい参加者用の合言葉'), newCode),
    h('p', { class: 'hint' }, '変更すると、これまでの招待URLは使えなくなります。'),
    h('label', { class: 'field' }, h('span', null, '新しい主催者パスフレーズ（8文字以上）'), newPass),
    h('button', { class: 'btn primary block', type: 'submit' }, '保存する'),
    ));
  }

  async function deleteTournament() {
    const name = lv.state.tournament.name;
    const typed = await promptSheet({
      title: '大会を削除',
      label: `確認のため大会名「${name}」を入力してください`,
      ok: '完全に削除する',
      hint: '名簿・対局・チップのすべてが消え、元に戻せません。',
    });
    if (typed === null) return;
    if (typed.trim() !== name) { toast('大会名が一致しないため、削除しませんでした'); return; }
    try {
      await api.adminDeleteTournament(lv.tid, lv.adminPass);
      sessions.remove(lv.tid);
      toast('大会を削除しました');
      go('/');
    } catch (e) { toastError(e); }
  }

  function downloadCsv() {
    const blob = new Blob([csvOf(lv)], { type: 'text/csv' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `${lv.state.tournament.name}_順位表.csv` });
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  async function forget() {
    if (!(await confirmSheet({ title: 'この端末から大会を外しますか？', body: '合言葉・自分の名前・主催者ログインの記憶が消えます。', ok: '外す', danger: true }))) return;
    sessions.remove(lv.tid);
    go('/');
  }

  render();
  return {
    update: () => {
      // 検索欄・入力中のテキストを消さないよう、入力中は作り直さない
      if (box.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
      render();
    },
  };
}

/** 大会を作った直後：名簿登録 → 招待URL共有 */
export function SetupView(root, lv) {
  const listBox = h('div');
  const renderList = () => {
    const ps = lv.state.players;
    mount(listBox, ps.length
      ? h('p', null, h('strong', null, `${ps.length}名`), h('span', { class: 'muted small' }, '　' + ps.slice(0, 40).map((p) => p.name).join('、') + (ps.length > 40 ? '…' : '')))
      : h('p', { class: 'muted small' }, 'まだ誰も登録されていません。入力画面の「＋ 名簿にない人」からも追加できます。'));
  };
  add(root, 
    h('h2', null, '大会を作成しました'),
    h('p', { class: 'muted' }, '続けて参加者を登録し、招待URLを参加者に送ってください。'),
    h('h2', null, '1. 参加者を登録'),
    h('div', { class: 'section stack' }, bulkAdd(lv), listBox),
    h('h2', null, '2. 参加者に入力画面を配る'),
    h('div', { class: 'section' }, inviteBox(lv)),
    h('p', { class: 'hint' }, '会場ではQRコードを見せ、LINEではURLを送ってください。主催者パスフレーズはURLに含まれません。'),
    h('a', { class: 'btn primary block', style: { marginTop: '18px' }, href: `#/t/${lv.tid}/input` }, 'はじめる'),
  );
  renderList();
  return { update: renderList };
}
