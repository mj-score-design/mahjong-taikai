-- 攻撃・異常系テスト：ブラウザと同じ anon 権限で、やってはいけない操作がすべて止まることを確認する
\set QUIET on
set role anon;
create temp table if not exists _a (k text primary key, v text);

create or replace function pg_temp.err(sql text, needle text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if needle is not null and position(needle in sqlerrm) = 0 then
      raise exception 'expected error containing "%", got "%" for: %', needle, sqlerrm, sql;
    end if;
    return;
  end;
  raise exception 'expected an error but succeeded: %', sql;
end $$;
create or replace function pg_temp.v(key text) returns text language sql as $$ select v from _a where k = key $$;
create or replace function pg_temp.res(a uuid, b uuid, c uuid, d uuid, sa int default 25000, sb int default 25000, sc int default 25000, sd int default 25000)
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('player_id', a, 'score', sa), jsonb_build_object('player_id', b, 'score', sb),
                           jsonb_build_object('player_id', c, 'score', sc), jsonb_build_object('player_id', d, 'score', sd))
$$;

-- 大会を2つ用意
do $$
declare t1 text; t2 text; r jsonb; ps uuid[];
begin
  t1 := public.create_tournament('大会1', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'admin-pass-1', 'c1');
  t2 := public.create_tournament('大会2', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'admin-pass-2', 'c2');
  insert into _a values ('t1', t1), ('t2', t2);
  perform public.add_players(t1, 'c1', array['a1','a2','a3','a4','a5','a6','a7','a8']);
  perform public.add_players(t2, 'c2', array['b1','b2','b3','b4']);
  select array_agg((x->>'id')::uuid order by x->>'name') into ps from jsonb_array_elements(public.get_state(t1, 'c1')->'players') x;
  for i in 1..8 loop insert into _a values ('a' || i, ps[i]); end loop;
  select array_agg((x->>'id')::uuid order by x->>'name') into ps from jsonb_array_elements(public.get_state(t2, 'c2')->'players') x;
  for i in 1..4 loop insert into _a values ('b' || i, ps[i]); end loop;
end $$;

-- ===== 1. 他の大会への干渉 =====
-- 大会1の合言葉で大会2を読む・書く
select pg_temp.err(format('select public.get_state(%L, %L)', pg_temp.v('t2'), 'c1'), '合言葉が違います');
select pg_temp.err(format('select public.add_players(%L, %L, array[''x''])', pg_temp.v('t2'), 'c1'), '合言葉が違います');
-- 大会2に、大会1の参加者で対局を登録
select pg_temp.err(format('select public.add_game(%L, %L, ''第1回戦'', '''', pg_temp.res(%L, %L, %L, %L))',
  pg_temp.v('t2'), 'c2', pg_temp.v('a1'), pg_temp.v('a2'), pg_temp.v('a3'), pg_temp.v('a4')), '登録されていない参加者');
-- 大会2の対局に1人だけ大会1の人を混ぜる
select pg_temp.err(format('select public.add_game(%L, %L, ''第1回戦'', '''', pg_temp.res(%L, %L, %L, %L))',
  pg_temp.v('t2'), 'c2', pg_temp.v('b1'), pg_temp.v('b2'), pg_temp.v('b3'), pg_temp.v('a4')), '登録されていない参加者');
-- 大会2のチップに大会1の人
select pg_temp.err(format('select public.set_chips(%L, %L, jsonb_build_array(jsonb_build_object(''player_id'', %L, ''count'', 5)))',
  pg_temp.v('t2'), 'c2', pg_temp.v('a1')), '登録されていない参加者');

-- 大会1の正しい対局（g1）を作る
do $$ begin
  insert into _a values ('g1', public.add_game(pg_temp.v('t1'), 'c1', '第1回戦', 'A卓',
    pg_temp.res(pg_temp.v('a1')::uuid, pg_temp.v('a2')::uuid, pg_temp.v('a3')::uuid, pg_temp.v('a4')::uuid, 40000, 30000, 20000, 10000),
    gen_random_uuid(), 'tok-g1')::text);
end $$;

-- 大会2の主催者パスで、大会1の対局・参加者・チップを操作 → 何も起きない／拒否
select pg_temp.err(format('select public.admin_delete_game(%L, %L, %L::uuid)', pg_temp.v('t1'), 'admin-pass-2', pg_temp.v('g1')), 'パスフレーズが違います');
do $$ begin
  perform public.admin_delete_game(pg_temp.v('t2'), 'admin-pass-2', pg_temp.v('g1')::uuid);
  perform public.admin_rename_player(pg_temp.v('t2'), 'admin-pass-2', pg_temp.v('a5')::uuid, '乗っ取り');
  perform public.admin_delete_player(pg_temp.v('t2'), 'admin-pass-2', pg_temp.v('a6')::uuid);
  perform public.admin_delete_chip(pg_temp.v('t2'), 'admin-pass-2', pg_temp.v('a1')::uuid);
  perform public.undo_game(pg_temp.v('t2'), 'c2', pg_temp.v('g1')::uuid, 'tok-g1');
  if jsonb_array_length(public.get_state(pg_temp.v('t1'), 'c1')->'games') <> 1 then raise exception 'cross-tournament delete/undo worked!'; end if;
  if (select count(*) from jsonb_array_elements(public.get_state(pg_temp.v('t1'), 'c1')->'players') x where x->>'name' = '乗っ取り') > 0 then
    raise exception 'cross-tournament rename worked!';
  end if;
  if jsonb_array_length(public.get_state(pg_temp.v('t1'), 'c1')->'players') <> 8 then raise exception 'cross-tournament player delete worked!'; end if;
end $$;
-- 他大会の対局を「修正」
select pg_temp.err(format('select public.admin_update_game(%L, %L, %L::uuid, '''', '''', pg_temp.res(%L, %L, %L, %L))',
  pg_temp.v('t2'), 'admin-pass-2', pg_temp.v('g1'), pg_temp.v('b1'), pg_temp.v('b2'), pg_temp.v('b3'), pg_temp.v('b4')), '対局が見つかりません');
-- 他大会のIDを再利用した対局登録
select pg_temp.err(format('select public.add_game(%L, %L, ''x'', '''', pg_temp.res(%L, %L, %L, %L), %L::uuid)',
  pg_temp.v('t2'), 'c2', pg_temp.v('b1'), pg_temp.v('b2'), pg_temp.v('b3'), pg_temp.v('b4'), pg_temp.v('g1')), 'IDが重複');

-- ===== 2. 取り消しの権限 =====
select pg_temp.err(format('select public.undo_game(%L, %L, %L::uuid, ''guess'')', pg_temp.v('t1'), 'c1', pg_temp.v('g1')), '登録した端末');
select pg_temp.err(format('select public.undo_game(%L, %L, %L::uuid, null)', pg_temp.v('t1'), 'c1', pg_temp.v('g1')), '登録した端末');
select pg_temp.err(format('select public.undo_chips(%L, %L, '''')', pg_temp.v('t1'), 'c1'), '取り消し用の情報');
-- 主催者が直した対局は、参加者の鍵では取り消せない
do $$ begin
  perform public.admin_update_game(pg_temp.v('t1'), 'admin-pass-1', pg_temp.v('g1')::uuid, '第1回戦', 'A卓',
    pg_temp.res(pg_temp.v('a1')::uuid, pg_temp.v('a2')::uuid, pg_temp.v('a3')::uuid, pg_temp.v('a4')::uuid, 41000, 29000, 20000, 10000));
end $$;
select pg_temp.err(format('select public.undo_game(%L, %L, %L::uuid, ''tok-g1'')', pg_temp.v('t1'), 'c1', pg_temp.v('g1')), '登録した端末');
-- 主催者が直したチップは、参加者の鍵で消えない
do $$ declare n int; begin
  perform public.set_chips(pg_temp.v('t1'), 'c1', jsonb_build_array(jsonb_build_object('player_id', pg_temp.v('a1'), 'count', 3)), null, 'chip-1');
  perform public.set_chips(pg_temp.v('t1'), 'c1', jsonb_build_array(jsonb_build_object('player_id', pg_temp.v('a1'), 'count', 4)), 'admin-pass-1');
  n := public.undo_chips(pg_temp.v('t1'), 'c1', 'chip-1');
  if n <> 0 then raise exception 'undo removed an admin-corrected chip'; end if;
end $$;
-- 5分を過ぎたら取り消せない（時刻を戻して確認）
do $$ begin
  insert into _a values ('g2', public.add_game(pg_temp.v('t1'), 'c1', '第2回戦', 'A卓',
    pg_temp.res(pg_temp.v('a1')::uuid, pg_temp.v('a2')::uuid, pg_temp.v('a3')::uuid, pg_temp.v('a4')::uuid), gen_random_uuid(), 'tok-g2')::text);
  perform public.set_chips(pg_temp.v('t1'), 'c1', jsonb_build_array(jsonb_build_object('player_id', pg_temp.v('a2'), 'count', -3)), null, 'chip-old');
end $$;
reset role;
update public.games set created_at = now() - interval '6 minutes' where id = (select v from _a where k = 'g2')::uuid;
update public.chips set created_at = now() - interval '6 minutes' where player_id = (select v from _a where k = 'a2')::uuid;
set role anon;
select pg_temp.err(format('select public.undo_game(%L, %L, %L::uuid, ''tok-g2'')', pg_temp.v('t1'), 'c1', pg_temp.v('g2')), '5分を過ぎた');
select pg_temp.err(format('select public.undo_chips(%L, %L, ''chip-old'')', pg_temp.v('t1'), 'c1'), '5分を過ぎた');

-- ===== 3. 同じ回戦の二重登録 =====
select pg_temp.err(format('select public.add_game(%L, %L, ''第1回戦'', ''B卓'', pg_temp.res(%L, %L, %L, %L))',
  pg_temp.v('t1'), 'c1', pg_temp.v('a1'), pg_temp.v('a5'), pg_temp.v('a6'), pg_temp.v('a7')), 'すでに入力されています');
-- 卓・回戦を空にした登録は止めない（回戦の区別がないため）
do $$ begin
  perform public.add_game(pg_temp.v('t1'), 'c1', '', '', pg_temp.res(pg_temp.v('a1')::uuid, pg_temp.v('a5')::uuid, pg_temp.v('a6')::uuid, pg_temp.v('a7')::uuid));
end $$;
-- 修正で別の回戦の対局と重なる場合も止める
select pg_temp.err(format('select public.admin_update_game(%L, %L, %L::uuid, ''第2回戦'', ''A卓'', pg_temp.res(%L, %L, %L, %L))',
  pg_temp.v('t1'), 'admin-pass-1', pg_temp.v('g1'), pg_temp.v('a1'), pg_temp.v('a2'), pg_temp.v('a3'), pg_temp.v('a4')), 'すでに入力されています');

-- ===== 4. 不正な値 =====
select pg_temp.err(format('select public.add_game(%L, %L, '''', '''', ''{"a":1}'')', pg_temp.v('t1'), 'c1'), '4名');
select pg_temp.err(format('select public.add_game(%L, %L, '''', '''', ''[1,2,3,4,5]'')', pg_temp.v('t1'), 'c1'), '4名');
select pg_temp.err(format('select public.add_game(%L, %L, '''', '''', ''[{},{},{},{}]'')', pg_temp.v('t1'), 'c1'), '未入力');
select pg_temp.err(format('select public.add_game(%L, %L, '''', '''', pg_temp.res(%L, %L, %L, %L, 99999999, -99924999, 25000, 25000))',
  pg_temp.v('t1'), 'c1', pg_temp.v('a5'), pg_temp.v('a6'), pg_temp.v('a7'), pg_temp.v('a8')), null);
select pg_temp.err(format($q$select public.add_game(%L, %L, '', '', jsonb_build_array(
  jsonb_build_object('player_id', %L, 'score', 'abc'), jsonb_build_object('player_id', %L, 'score', 25000),
  jsonb_build_object('player_id', %L, 'score', 25000), jsonb_build_object('player_id', %L, 'score', 25000)))$q$,
  pg_temp.v('t1'), 'c1', pg_temp.v('a5'), pg_temp.v('a6'), pg_temp.v('a7'), pg_temp.v('a8')), null);
select pg_temp.err(format($q$select public.add_game(%L, %L, '', '', jsonb_build_array(
  jsonb_build_object('player_id', 'not-a-uuid', 'score', 25000), jsonb_build_object('player_id', %L, 'score', 25000),
  jsonb_build_object('player_id', %L, 'score', 25000), jsonb_build_object('player_id', %L, 'score', 25000)))$q$,
  pg_temp.v('t1'), 'c1', pg_temp.v('a6'), pg_temp.v('a7'), pg_temp.v('a8')), null);
select pg_temp.err(format('select public.set_chips(%L, %L, ''"x"'')', pg_temp.v('t1'), 'c1'), '不正');
select pg_temp.err(format('select public.set_chips(%L, %L, jsonb_build_array(jsonb_build_object(''player_id'', %L, ''count'', 9999999)))',
  pg_temp.v('t1'), 'c1', pg_temp.v('a8')), null);
select pg_temp.err(format('select public.add_players(%L, %L, array[%L])', pg_temp.v('t1'), 'c1', repeat('長', 41)), '長すぎます');
select pg_temp.err($q$select public.create_tournament('x', null, '{"startPoints":25050,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'abcdefgh', '1')$q$, '持ち点');
select pg_temp.err($q$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":["a",10,-10,-30],"oka":true,"chipPt":2}', 'abcdefgh', '1')$q$, 'ウマ');
select pg_temp.err($q$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":"yes","chipPt":2}', 'abcdefgh', '1')$q$, 'オカ');
select pg_temp.err($q$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":-1}', 'abcdefgh', '1')$q$, 'チップ');
select pg_temp.err($q$select public.create_tournament('', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'abcdefgh', '1')$q$, '大会名');
select pg_temp.err($q$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'abcdefgh', 'abcdefgh')$q$, '別のもの');
select pg_temp.err($q$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'abcdefgh', '   ')$q$, '合言葉');
select pg_temp.err(format('select public.get_state(%L, null)', pg_temp.v('t1')), '合言葉が違います');
select pg_temp.err(format('select public.get_state(%L, '''')', pg_temp.v('t1')), '合言葉が違います');
select pg_temp.err(format('select public.verify_admin(%L, null)', pg_temp.v('t1')), 'パスフレーズが違います');

-- SQLとして解釈されそうな名前・見えない文字・文字の向きを変える記号
do $$ declare st jsonb; names text; begin
  perform public.add_players(pg_temp.v('t2'), 'c2', array[
    $n$'); drop table public.players; --$n$, e'見え​ない', e'‮逆向き', '<img src=x onerror=alert(1)>', e'改\n行']);
  st := public.get_state(pg_temp.v('t2'), 'c2');
  select string_agg(x->>'name', '|' order by x->>'name') into names from jsonb_array_elements(st->'players') x;
  if position(chr(8203) in names) > 0 or position(chr(8238) in names) > 0 or position(chr(10) in names) > 0 then
    raise exception 'invisible/control chars kept: %', names;
  end if;
  if position('drop table' in names) = 0 or position('<img' in names) = 0 then raise exception 'names not stored literally: %', names; end if;
end $$;

-- 参加者は200名まで
do $$ declare arr text[]; begin
  select array_agg('p' || g) into arr from generate_series(1, 191) g;  -- 既存9名＋191名＝200名
  perform public.add_players(pg_temp.v('t2'), 'c2', arr);
end $$;
select pg_temp.err(format('select public.add_players(%L, %L, array[''over1'',''over2''])', pg_temp.v('t2'), 'c2'), '200名');

-- ===== 5. 内部の関数・表には触れない =====
select pg_temp.err('select private.check_code(''x'', ''y'')', 'permission denied');
select pg_temp.err('select private.save_results(''x'', gen_random_uuid(), ''[]'')', 'permission denied');
select pg_temp.err('select * from public.game_results', 'permission denied');
select pg_temp.err('update public.tournaments set name = ''x''', 'permission denied');
select pg_temp.err('delete from public.chips', 'permission denied');
select pg_temp.err('select admin_hash from public.tournaments', 'permission denied');

-- ===== 6. 大会設定 =====
select pg_temp.err(format($q$select public.admin_update_tournament(%L, 'admin-pass-1', 'x', null, '{"startPoints":30000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":false,"chipPt":2}')$q$, pg_temp.v('t1')), '原点');
do $$ begin
  -- 持ち点以外は対局後でも変えられる
  perform public.admin_update_tournament(pg_temp.v('t1'), 'admin-pass-1', '大会1改', '2026-12-24',
    '{"startPoints":25000,"returnPoints":25000,"uma":[20,10,-10,-20],"oka":false,"chipPt":1}');
end $$;
select pg_temp.err(format($q$select public.admin_update_tournament(%L, 'admin-pass-1', 'x', null, '{"startPoints":25000,"returnPoints":25000,"uma":[20,10,-10,-20],"oka":false,"chipPt":1}', null, 'short')$q$, pg_temp.v('t1')), '8文字');

-- ===== 7. 大会の削除で全部消える =====
do $$ begin perform public.admin_delete_tournament(pg_temp.v('t1'), 'admin-pass-1'); end $$;
reset role;
do $$ begin
  if exists (select 1 from public.players where tournament_id = (select v from _a where k = 't1'))
     or exists (select 1 from public.chips where tournament_id = (select v from _a where k = 't1'))
     or exists (select 1 from public.games where tournament_id = (select v from _a where k = 't1'))
     or exists (select 1 from public.game_results where player_id = (select v from _a where k = 'a1')::uuid) then
    raise exception 'tournament delete left rows behind';
  end if;
end $$;
set role anon;

-- ===== 8. いたずら防止：1時間に30大会まで =====
do $$ declare n int := (select 0); begin
  for i in 1..40 loop
    begin
      perform public.create_tournament('連続' || i, null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'abcdefgh', '1');
      n := n + 1;
    exception when others then
      if position('作られすぎ' in sqlerrm) = 0 then raise; end if;
    end;
  end loop;
  if n >= 40 then raise exception 'rate limit not applied'; end if;
end $$;

reset role;
select 'attack tests ok' as result;
