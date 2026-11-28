// 参加者が自分の名前を選ぶ画面（順位表で自分をハイライトするため）
import { h, add, mount, matches, toast, toastError } from '../ui.js';
import { api } from '../api.js';
import { sessions } from '../store.js';
import { go } from '../nav.js';

export function WhoView(root, lv) {
  const q = h('input', { class: 'input', type: 'search', placeholder: '名前で絞り込み', autocomplete: 'off' });
  const list = h('div', { class: 'picker-list' });
  const newName = h('input', { class: 'input', placeholder: '名簿にない場合は名前を入力', maxlength: 40, autocomplete: 'off' });

  function pick(id) {
    lv.setMe(id);
    sessions.set(lv.tid, { skipMe: true });
    go(`/t/${lv.tid}/rank`, { replace: true });
  }

  function render() {
    const players = lv.state.players.filter((p) => matches(p.name, q.value));
    mount(list, players.length
      ? players.map((p) => h('button', { type: 'button', onclick: () => pick(p.id) }, p.name))
      : h('p', { class: 'muted small' }, '該当する名前がありません'));
  }

  async function register(e) {
    e.preventDefault();
    const nm = newName.value.trim();
    if (!nm) return;
    try {
      const r = await api.addPlayers(lv.tid, lv.code, [nm]);
      await lv.refresh(true);
      const p = lv.state.players.find((x) => x.name === nm.replace(/\s+/g, ' '));
      if (r.skipped.length) toast('その名前はすでに登録されています');
      if (p) pick(p.id);
    } catch (err) { toastError(err); }
  }

  add(root, 
    h('h2', null, 'あなたの名前を選んでください'),
    h('p', { class: 'muted small' }, '順位表で自分の行が目立つようになります。あとでメニューから変更できます。'),
    h('div', { class: 'search' }, q),
    list,
    h('form', { class: 'section stack', onsubmit: register },
      h('label', { class: 'field' }, h('span', null, '新しく参加登録する'), newName),
      h('button', { class: 'btn block', type: 'submit' }, '登録して選ぶ')),
    h('button', { class: 'btn ghost block', onclick: () => { sessions.set(lv.tid, { skipMe: true }); go(`/t/${lv.tid}/rank`, { replace: true }); } }, '選ばずに順位表を見る'),
  );
  q.addEventListener('input', render);
  render();
  return { update: render };
}
