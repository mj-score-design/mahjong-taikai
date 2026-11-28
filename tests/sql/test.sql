-- anon（ブラウザと同じ権限）で一連の操作を検証する
\set QUIET on
set role anon;

create temp table if not exists _t (k text primary key, v text);

-- ヘルパ：例外が起きることを確認
create or replace function pg_temp.expect_error(sql text, needle text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if position(needle in sqlerrm) = 0 then
      raise exception 'expected error containing "%", got "%"', needle, sqlerrm;
    end if;
    return;
  end;
  raise exception 'expected error containing "%", but succeeded: %', needle, sql;
end $$;

-- テーブル直接アクセスは不可
select pg_temp.expect_error('select * from public.tournaments', 'permission denied');
select pg_temp.expect_error('insert into public.players(tournament_id,name) values (''x'',''y'')', 'permission denied');
select pg_temp.expect_error('select private.random_id(5)', 'permission denied');

-- 大会作成
insert into _t values ('tid', public.create_tournament('テスト大会', '2026-12-01',
  '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'admin-pass-123', '1234'));
select pg_temp.expect_error($$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10],"oka":true,"chipPt":2}', 'abcdefgh', '1')$$, 'ウマ');
select pg_temp.expect_error($$select public.create_tournament('x', null, '{"startPoints":25000,"returnPoints":30000,"uma":[30,10,-10,-30],"oka":true,"chipPt":2}', 'abcdefg', '1')$$, '8文字');

-- 合言葉
select pg_temp.expect_error(format('select public.get_state(%L, %L)', (select v from _t where k='tid'), 'wrong'), '合言葉が違います');
select pg_temp.expect_error($$select public.get_state('nope', '1234')$$, '見つかりません');
do $$ begin
  if public.get_version((select v from _t where k='tid'), '1234') <> 1 then raise exception 'version should be 1'; end if;
  -- 主催者パスフレーズでも閲覧できる
  perform public.get_state((select v from _t where k='tid'), 'admin-pass-123');
end $$;

-- 参加者一括登録（重複・空行・空白の正規化）
do $$
declare r jsonb; tid text := (select v from _t where k='tid');
begin
  r := public.add_players(tid, '1234', array['山田', '  佐藤  ', '', '鈴木', '田中', '山田', '高橋　太郎', e'山\u200b田']);
  if jsonb_array_length(r->'added') <> 5 then raise exception 'added %', r; end if;
  if jsonb_array_length(r->'skipped') <> 2 then raise exception 'skipped %', r; end if;
  -- 貼り付けた順番が保たれる（同じ時刻に登録されても名前順にならない）
  if (select string_agg(x->>'name', ',') from jsonb_array_elements(public.get_state(tid, '1234')->'players') x)
     <> '山田,佐藤,鈴木,田中,高橋 太郎' then
    raise exception 'order %', public.get_state(tid, '1234')->'players';
  end if;
end $$;

-- 対局登録
do $$
declare
  tid text := (select v from _t where k='tid');
  s jsonb; p uuid[]; gid uuid; v1 bigint;
begin
  s := public.get_state(tid, '1234');
  select array_agg((x->>'id')::uuid order by x->>'name') into p from jsonb_array_elements(s->'players') x;
  insert into _t values ('p0', p[1]), ('p1', p[2]), ('p2', p[3]), ('p3', p[4]), ('p4', p[5]);
  v1 := public.get_version(tid, '1234');
  gid := public.add_game(tid, '1234', '第1回戦', 'A卓', jsonb_build_array(
    jsonb_build_object('player_id', p[1], 'score', 42000),
    jsonb_build_object('player_id', p[2], 'score', 31000),
    jsonb_build_object('player_id', p[3], 'score', 18000),
    jsonb_build_object('player_id', p[4], 'score', 9000)));
  insert into _t values ('g1', gid);
  if public.get_version(tid, '1234') <= v1 then raise exception 'version not bumped'; end if;
  s := public.get_state(tid, '1234');
  if s->>'role' <> 'player' then raise exception 'role %', s->>'role'; end if;
  if jsonb_array_length(s->'games') <> 1 then raise exception 'games %', s->'games'; end if;
  if s->'games'->0->'results'->0 ? 'score' then raise exception 'player must not see scores'; end if;
  s := public.get_state(tid, 'admin-pass-123');
  if s->>'role' <> 'admin' then raise exception 'role %', s->>'role'; end if;
  if (s->'games'->0->'results'->0->>'score')::int <> 42000 then raise exception 'seat order broken'; end if;
end $$;

-- 対局の検証エラー
select pg_temp.expect_error(format($f$select public.add_game(%L,'1234','','',
  jsonb_build_array(jsonb_build_object('player_id',%L::uuid,'score',42000),jsonb_build_object('player_id',%L::uuid,'score',31000),
  jsonb_build_object('player_id',%L::uuid,'score',18000),jsonb_build_object('player_id',%L::uuid,'score',8000)))$f$,
  (select v from _t where k='tid'), (select v from _t where k='p0'), (select v from _t where k='p1'),
  (select v from _t where k='p2'), (select v from _t where k='p3')), '合計');
select pg_temp.expect_error(format($f$select public.add_game(%L,'1234','','',
  jsonb_build_array(jsonb_build_object('player_id',%L::uuid,'score',42000),jsonb_build_object('player_id',%L::uuid,'score',31000),
  jsonb_build_object('player_id',%L::uuid,'score',18000),jsonb_build_object('player_id',%L::uuid,'score',9000)))$f$,
  (select v from _t where k='tid'), (select v from _t where k='p0'), (select v from _t where k='p0'),
  (select v from _t where k='p2'), (select v from _t where k='p3')), '2回');
select pg_temp.expect_error(format($f$select public.add_game(%L,'1234','','',
  jsonb_build_array(jsonb_build_object('player_id',%L::uuid,'score',42050),jsonb_build_object('player_id',%L::uuid,'score',30950),
  jsonb_build_object('player_id',%L::uuid,'score',18000),jsonb_build_object('player_id',%L::uuid,'score',9000)))$f$,
  (select v from _t where k='tid'), (select v from _t where k='p0'), (select v from _t where k='p1'),
  (select v from _t where k='p2'), (select v from _t where k='p3')), '100点');
select pg_temp.expect_error(format($f$select public.add_game(%L,'1234','','','[]')$f$, (select v from _t where k='tid')), '4名');
-- 失敗した登録はロールバックされている（対局は1件のまま）
do $$ begin
  if jsonb_array_length(public.get_state((select v from _t where k='tid'), '1234')->'games') <> 1 then
    raise exception 'failed insert left a game behind';
  end if;
end $$;

-- 参加者は編集・削除できない
select pg_temp.expect_error(format('select public.admin_delete_game(%L, %L, %L::uuid)',
  (select v from _t where k='tid'), '1234', (select v from _t where k='g1')), 'パスフレーズが違います');
select pg_temp.expect_error(format('select public.verify_admin(%L, %L)', (select v from _t where k='tid'), 'bad'), 'パスフレーズが違います');

-- チップ：未登録は誰でも登録、登録済みは主催者のみ上書き
do $$
declare tid text := (select v from _t where k='tid'); r jsonb; s jsonb;
begin
  r := public.set_chips(tid, '1234', jsonb_build_array(
    jsonb_build_object('player_id', (select v from _t where k='p0'), 'count', 5),
    jsonb_build_object('player_id', (select v from _t where k='p1'), 'count', -3)));
  if (r->>'inserted')::int <> 2 then raise exception 'chips %', r; end if;
  r := public.set_chips(tid, '1234', jsonb_build_array(
    jsonb_build_object('player_id', (select v from _t where k='p0'), 'count', 99),
    jsonb_build_object('player_id', (select v from _t where k='p2'), 'count', -2)));
  if (r->>'inserted')::int <> 1 or jsonb_array_length(r->'skipped') <> 1 then raise exception 'chips2 %', r; end if;
  r := public.set_chips(tid, '1234', jsonb_build_array(
    jsonb_build_object('player_id', (select v from _t where k='p0'), 'count', 4)), 'admin-pass-123');
  if (r->>'updated')::int <> 1 then raise exception 'chips3 %', r; end if;
  s := public.get_state(tid, '1234');
  if s->'chips'->0 ? 'count' then raise exception 'player must not see chip counts'; end if;
  s := public.get_state(tid, 'admin-pass-123');
  if (select (c->>'count')::int from jsonb_array_elements(s->'chips') c where c->>'player_id' = (select v from _t where k='p0')) <> 4 then
    raise exception 'chip not updated';
  end if;
end $$;
select pg_temp.expect_error(format($f$select public.set_chips(%L,'1234','[]','wrong')$f$, (select v from _t where k='tid')), 'パスフレーズ');

-- 再送しても1件・取り消し（登録した端末の鍵・5分以内）
do $$
declare
  tid text := (select v from _t where k='tid');
  gid uuid := gen_random_uuid();
  res jsonb := jsonb_build_array(
    jsonb_build_object('player_id', (select v from _t where k='p0'), 'score', 25000),
    jsonb_build_object('player_id', (select v from _t where k='p1'), 'score', 25000),
    jsonb_build_object('player_id', (select v from _t where k='p2'), 'score', 25000),
    jsonb_build_object('player_id', (select v from _t where k='p4'), 'score', 25000));
  n0 int := jsonb_array_length(public.get_state(tid, '1234')->'games');
  r jsonb;
begin
  perform public.add_game(tid, '1234', '第9回戦', 'Z卓', res, gid, 'tok-1');
  perform public.add_game(tid, '1234', '第9回戦', 'Z卓', res, gid, 'tok-1');  -- 再送
  if jsonb_array_length(public.get_state(tid, '1234')->'games') <> n0 + 1 then raise exception 'retry duplicated'; end if;
  begin
    perform public.undo_game(tid, '1234', gid, 'wrong-token');
    raise exception 'undo with wrong token succeeded';
  exception when others then
    if position('登録した端末' in sqlerrm) = 0 then raise; end if;
  end;
  perform public.undo_game(tid, '1234', gid, 'tok-1');
  if jsonb_array_length(public.get_state(tid, '1234')->'games') <> n0 then raise exception 'undo failed'; end if;
  perform public.undo_game(tid, '1234', gid, 'tok-1');  -- 2回目は何もしない

  -- チップの取り消しは、その回に新しく登録した分だけ
  r := public.set_chips(tid, '1234', jsonb_build_array(jsonb_build_object('player_id', (select v from _t where k='p4'), 'count', 7)), null, 'chip-tok');
  if (r->>'inserted')::int <> 1 then raise exception 'chip insert %', r; end if;
  if public.undo_chips(tid, '1234', 'chip-tok') <> 1 then raise exception 'chip undo'; end if;
  if public.undo_chips(tid, '1234', 'chip-tok') <> 0 then raise exception 'chip undo twice'; end if;
end $$;

-- 主催者操作
do $$
declare tid text := (select v from _t where k='tid'); s jsonb;
begin
  perform public.verify_admin(tid, 'admin-pass-123');
  perform public.admin_update_game(tid, 'admin-pass-123', (select v from _t where k='g1')::uuid, '第1回戦', 'B卓', jsonb_build_array(
    jsonb_build_object('player_id', (select v from _t where k='p0'), 'score', 40000),
    jsonb_build_object('player_id', (select v from _t where k='p1'), 'score', 30000),
    jsonb_build_object('player_id', (select v from _t where k='p2'), 'score', 20000),
    jsonb_build_object('player_id', (select v from _t where k='p4'), 'score', 10000)));
  s := public.get_state(tid, 'admin-pass-123');
  if s->'games'->0->>'table_label' <> 'B卓' then raise exception 'update failed'; end if;
  perform public.admin_rename_player(tid, 'admin-pass-123', (select v from _t where k='p3')::uuid, '田中改');
  perform public.admin_delete_player(tid, 'admin-pass-123', (select v from _t where k='p3')::uuid);  -- 対局から外れたので削除可
  perform public.admin_delete_chip(tid, 'admin-pass-123', (select v from _t where k='p2')::uuid);
  perform public.admin_update_tournament(tid, 'admin-pass-123', 'テスト大会2', '2026-12-02',
    '{"startPoints":25000,"returnPoints":30000,"uma":[20,10,-10,-20],"oka":true,"chipPt":1}', '5678', null);
  s := public.get_state(tid, '5678');
  if s->'tournament'->>'name' <> 'テスト大会2' then raise exception 'rename tournament failed'; end if;
  if jsonb_array_length(s->'players') <> 4 then raise exception 'player delete failed'; end if;
  if jsonb_array_length(s->'chips') <> 2 then raise exception 'chip delete failed %', s->'chips'; end if;
end $$;
select pg_temp.expect_error(format('select public.get_state(%L, %L)', (select v from _t where k='tid'), '1234'), '合言葉が違います');
select pg_temp.expect_error(format('select public.admin_delete_player(%L, %L, %L::uuid)',
  (select v from _t where k='tid'), 'admin-pass-123', (select v from _t where k='p0')), '対局記録');
select pg_temp.expect_error(format($f$select public.admin_update_tournament(%L,'admin-pass-123','x',null,'{"startPoints":30000,"returnPoints":30000,"uma":[20,10,-10,-20],"oka":false,"chipPt":1}')$f$,
  (select v from _t where k='tid')), '原点');

do $$ begin
  perform public.admin_delete_game((select v from _t where k='tid'), 'admin-pass-123', (select v from _t where k='g1')::uuid);
  if jsonb_array_length(public.get_state((select v from _t where k='tid'), '5678')->'games') <> 0 then raise exception 'delete game failed'; end if;
  if public.ping() < 1 then raise exception 'ping'; end if;
end $$;

select pg_temp.expect_error(format('select public.admin_delete_tournament(%L, %L)', (select v from _t where k='tid'), 'bad'), 'パスフレーズ');
do $$ begin
  perform public.admin_delete_tournament((select v from _t where k='tid'), 'admin-pass-123');
end $$;
select pg_temp.expect_error(format('select public.get_state(%L, %L)', (select v from _t where k='tid'), '5678'), '見つかりません');

reset role;
select 'all assertions ok' as result;
