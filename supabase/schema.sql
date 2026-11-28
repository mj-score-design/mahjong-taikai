-- =====================================================================
-- 麻雀大会運営アプリ  データベース定義（Supabase / PostgreSQL 15+）
--
-- Supabase の「SQL Editor」にこのファイルの中身を全部貼り付けて「Run」。
-- 何度実行しても壊れないように作ってあります（関数は作り直し、表は既存なら維持）。
--
-- 方針:
--  * 表（テーブル）はブラウザから直接読めない／書けない（RLS有効・権限なし）。
--  * 読み書きはすべて下の関数（RPC）経由。関数の中で合言葉・主催者パスフレーズを照合する。
--  * 主催者パスフレーズは bcrypt でハッシュ化して保存（平文は保存しない）。
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------
-- テーブル
-- ---------------------------------------------------------------------
create table if not exists public.tournaments (
  id          text primary key,
  name        text not null check (char_length(name) between 1 and 100),
  held_on     date,
  rules       jsonb not null,
  admin_hash  text not null,
  code_hash   text not null,
  version     bigint not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.players (
  id            uuid primary key default gen_random_uuid(),
  tournament_id text not null references public.tournaments(id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 40),
  created_at    timestamptz not null default now(),
  unique (tournament_id, name)
);

create table if not exists public.games (
  id            uuid primary key default gen_random_uuid(),
  tournament_id text not null references public.tournaments(id) on delete cascade,
  round_label   text not null default '' check (char_length(round_label) <= 40),
  table_label   text not null default '' check (char_length(table_label) <= 40),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists games_tournament_idx on public.games (tournament_id, created_at);

create table if not exists public.game_results (
  game_id   uuid not null references public.games(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete restrict,
  seat      smallint not null check (seat between 0 and 3),
  score     integer not null check (score % 100 = 0 and score between -1000000 and 1000000),
  primary key (game_id, player_id),
  unique (game_id, seat)
);
create index if not exists game_results_player_idx on public.game_results (player_id);

create table if not exists public.chips (
  tournament_id text not null references public.tournaments(id) on delete cascade,
  player_id     uuid not null references public.players(id) on delete restrict,
  count         integer not null check (count between -100000 and 100000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (tournament_id, player_id)
);

alter table public.tournaments  enable row level security;
alter table public.players      enable row level security;
alter table public.games        enable row level security;
alter table public.game_results enable row level security;
alter table public.chips        enable row level security;

revoke all on public.tournaments, public.players, public.games, public.game_results, public.chips
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 内部用の関数（private スキーマ。ブラウザからは呼べない）
-- ---------------------------------------------------------------------
create or replace function private.random_id(n int) returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'abcdefghijkmnpqrstuvwxyz23456789';
  b bytea := extensions.gen_random_bytes(n);
  out text := '';
begin
  for i in 0..n-1 loop
    out := out || substr(alphabet, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  return out;
end $$;

create or replace function private.code_hash(p_tid text, p_code text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(p_tid || ':' || btrim(coalesce(p_code, '')), 'sha256'), 'hex')
$$;

-- 参加者の合言葉チェック。主催者パスフレーズでも通す。戻り値は役割（'admin' / 'player'）
drop function if exists private.check_code(text, text);
create or replace function private.check_code(p_tid text, p_code text) returns text
language plpgsql stable set search_path = '' as $$
declare t public.tournaments%rowtype;
begin
  select * into t from public.tournaments where id = p_tid;
  if not found then
    raise exception '大会が見つかりません' using errcode = 'P0002';
  end if;
  -- 参加者の合言葉（軽いSHA-256）を先に照合し、毎回の重いbcryptを避ける
  if t.code_hash = private.code_hash(p_tid, p_code) then
    return 'player';
  end if;
  if t.admin_hash = extensions.crypt(coalesce(p_code, ''), t.admin_hash) then
    return 'admin';
  end if;
  raise exception '合言葉が違います' using errcode = '28P01';
end $$;

create or replace function private.check_admin(p_tid text, p_pass text) returns void
language plpgsql stable set search_path = '' as $$
declare h text;
begin
  select admin_hash into h from public.tournaments where id = p_tid;
  if not found then
    raise exception '大会が見つかりません' using errcode = 'P0002';
  end if;
  if h is distinct from extensions.crypt(coalesce(p_pass, ''), h) then
    raise exception '主催者パスフレーズが違います' using errcode = '28P01';
  end if;
end $$;

create or replace function private.clean_text(t text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(
           regexp_replace(coalesce(t, ''), '[[:cntrl:]\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]', '', 'g'),
           '\s+', ' ', 'g')
$$;

create or replace function private.bump(p_tid text) returns void
language sql volatile set search_path = '' as $$
  update public.tournaments set version = version + 1, updated_at = now() where id = p_tid;
$$;

create or replace function private.validate_rules(r jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  sp int; rp int; chip numeric; u jsonb;
begin
  if jsonb_typeof(r) <> 'object' then
    raise exception 'ルール設定が不正です';
  end if;
  sp := (r->>'startPoints')::int;
  rp := (r->>'returnPoints')::int;
  chip := (r->>'chipPt')::numeric;
  u := r->'uma';
  if sp is null or sp < 1000 or sp > 1000000 or sp % 100 <> 0 then
    raise exception '持ち点（原点）が不正です';
  end if;
  if rp is null or rp < 1000 or rp > 1000000 or rp % 100 <> 0 then
    raise exception '返し点が不正です';
  end if;
  if jsonb_typeof(u) <> 'array' or jsonb_array_length(u) <> 4 then
    raise exception 'ウマは4つの数値で指定してください';
  end if;
  for i in 0..3 loop
    if jsonb_typeof(u->i) <> 'number' or abs((u->>i)::numeric) > 1000 then
      raise exception 'ウマの値が不正です';
    end if;
  end loop;
  if jsonb_typeof(r->'oka') <> 'boolean' then
    raise exception 'オカ有無の指定が不正です';
  end if;
  if chip is null or chip < 0 or chip > 10000 then
    raise exception 'チップ単価が不正です';
  end if;
  return jsonb_build_object(
    'startPoints', sp, 'returnPoints', rp, 'uma', u,
    'oka', (r->>'oka')::boolean, 'chipPt', chip
  );
end $$;

-- 対局結果（4名分）の検証と保存
create or replace function private.save_results(p_tid text, p_game_id uuid, p_results jsonb) returns void
language plpgsql volatile set search_path = '' as $$
declare
  sp int;
  total bigint := 0;
  e jsonb;
  pid uuid;
  sc int;
  ids uuid[] := '{}';
begin
  select (rules->>'startPoints')::int into sp from public.tournaments where id = p_tid;
  if jsonb_typeof(p_results) <> 'array' or jsonb_array_length(p_results) <> 4 then
    raise exception '対局者は4名を指定してください';
  end if;
  for i in 0..3 loop
    e := p_results->i;
    pid := (e->>'player_id')::uuid;
    sc := (e->>'score')::int;
    if pid is null or sc is null then
      raise exception '対局者または素点が未入力です';
    end if;
    if pid = any(ids) then
      raise exception '同じ人が2回選ばれています';
    end if;
    if not exists (select 1 from public.players where id = pid and tournament_id = p_tid) then
      raise exception '大会に登録されていない参加者が含まれています';
    end if;
    if sc % 100 <> 0 then
      raise exception '素点は100点単位で入力してください';
    end if;
    ids := ids || pid;
    total := total + sc;
  end loop;
  if total <> sp::bigint * 4 then
    raise exception '素点の合計が % 点になっていません（現在 % 点）', sp * 4, total;
  end if;
  delete from public.game_results where game_id = p_game_id;
  for i in 0..3 loop
    e := p_results->i;
    insert into public.game_results (game_id, player_id, seat, score)
    values (p_game_id, (e->>'player_id')::uuid, i, (e->>'score')::int);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 公開関数（RPC）：参加者向け
-- ---------------------------------------------------------------------
create or replace function public.ping() returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.tournaments;
$$;

create or replace function public.create_tournament(
  p_name text, p_held_on date, p_rules jsonb, p_admin_pass text, p_code text
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  new_id text;
  r jsonb := private.validate_rules(p_rules);
begin
  if char_length(btrim(coalesce(p_name, ''))) = 0 then
    raise exception '大会名を入力してください';
  end if;
  if char_length(coalesce(p_admin_pass, '')) < 8 then
    raise exception '主催者パスフレーズは8文字以上にしてください';
  end if;
  if char_length(btrim(coalesce(p_code, ''))) < 1 then
    raise exception '参加者用の合言葉を入力してください';
  end if;
  if btrim(p_code) = p_admin_pass then
    raise exception '合言葉と主催者パスフレーズは別のものにしてください';
  end if;
  -- いたずら防止：1時間に作れる大会数の上限
  if (select count(*) from public.tournaments where created_at > now() - interval '1 hour') >= 30 then
    raise exception '短時間に大会が作られすぎています。しばらく待ってからお試しください';
  end if;
  loop
    new_id := private.random_id(10);
    exit when not exists (select 1 from public.tournaments where id = new_id);
  end loop;
  insert into public.tournaments (id, name, held_on, rules, admin_hash, code_hash)
  values (new_id, btrim(private.clean_text(p_name)), p_held_on, r,
          extensions.crypt(p_admin_pass, extensions.gen_salt('bf', 10)),
          private.code_hash(new_id, p_code));
  return new_id;
end $$;

create or replace function public.get_version(p_tid text, p_code text) returns bigint
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.check_code(p_tid, p_code);
  return (select version from public.tournaments where id = p_tid);
end $$;

-- 参加者（合言葉）には素点・チップ枚数を返さない（順位が分からないようにする）
create or replace function public.get_state(p_tid text, p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  res jsonb;
  role text := private.check_code(p_tid, p_code);
  full_access boolean := role = 'admin';
begin
  select jsonb_build_object(
    'role', role,
    'tournament', jsonb_build_object(
      'id', t.id, 'name', t.name, 'held_on', t.held_on, 'rules', t.rules,
      'version', t.version, 'created_at', t.created_at),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'created_at', p.created_at)
                       order by p.created_at, p.name)
      from public.players p where p.tournament_id = t.id), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'round_label', g.round_label, 'table_label', g.table_label,
               'created_at', g.created_at, 'updated_at', g.updated_at,
               'results', (select jsonb_agg(
                                    case when full_access
                                         then jsonb_build_object('player_id', r.player_id, 'score', r.score)
                                         else jsonb_build_object('player_id', r.player_id) end
                                    order by r.seat)
                           from public.game_results r where r.game_id = g.id))
             order by g.created_at)
      from public.games g where g.tournament_id = t.id), '[]'::jsonb),
    'chips', coalesce((
      select jsonb_agg(case when full_access
                            then jsonb_build_object('player_id', c.player_id, 'count', c.count, 'updated_at', c.updated_at)
                            else jsonb_build_object('player_id', c.player_id) end)
      from public.chips c where c.tournament_id = t.id), '[]'::jsonb)
  ) into res
  from public.tournaments t where t.id = p_tid;
  return res;
end $$;

create or replace function public.add_players(p_tid text, p_code text, p_names text[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  nm text;
  added jsonb := '[]'::jsonb;
  skipped jsonb := '[]'::jsonb;
  new_id uuid;
begin
  perform private.check_code(p_tid, p_code);
  foreach nm in array coalesce(p_names, '{}') loop
    nm := btrim(private.clean_text(nm));
    continue when nm = '';
    if char_length(nm) > 40 then
      raise exception '名前が長すぎます（40文字まで）：%', left(nm, 20);
    end if;
    if exists (select 1 from public.players where tournament_id = p_tid and name = nm) then
      skipped := skipped || to_jsonb(nm);
      continue;
    end if;
    if (select count(*) from public.players where tournament_id = p_tid) >= 200 then
      raise exception '参加者は200名までです';
    end if;
    insert into public.players (tournament_id, name) values (p_tid, nm) returning id into new_id;
    added := added || jsonb_build_object('id', new_id, 'name', nm);
  end loop;
  if jsonb_array_length(added) > 0 then
    perform private.bump(p_tid);
  end if;
  return jsonb_build_object('added', added, 'skipped', skipped);
end $$;

create or replace function public.add_game(
  p_tid text, p_code text, p_round text, p_table text, p_results jsonb
) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare gid uuid;
begin
  perform private.check_code(p_tid, p_code);
  if (select count(*) from public.games where tournament_id = p_tid) >= 2000 then
    raise exception '対局数の上限に達しました';
  end if;
  insert into public.games (tournament_id, round_label, table_label)
  values (p_tid, left(btrim(private.clean_text(p_round)), 40), left(btrim(private.clean_text(p_table)), 40))
  returning id into gid;
  perform private.save_results(p_tid, gid, p_results);
  perform private.bump(p_tid);
  return gid;
end $$;

-- チップ一括登録。未登録の人だけ登録される。
-- 主催者パスフレーズ（p_admin_pass）が正しければ、登録済みの人も上書きする。
create or replace function public.set_chips(
  p_tid text, p_code text, p_entries jsonb, p_admin_pass text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  is_admin boolean := false;
  e jsonb;
  pid uuid;
  cnt int;
  inserted int := 0;
  updated int := 0;
  skipped jsonb := '[]'::jsonb;
begin
  perform private.check_code(p_tid, p_code);
  if p_admin_pass is not null and p_admin_pass <> '' then
    perform private.check_admin(p_tid, p_admin_pass);
    is_admin := true;
  end if;
  if jsonb_typeof(p_entries) <> 'array' then
    raise exception '入力データが不正です';
  end if;
  for e in select * from jsonb_array_elements(p_entries) loop
    pid := (e->>'player_id')::uuid;
    cnt := (e->>'count')::int;
    if pid is null or cnt is null then
      continue;
    end if;
    if not exists (select 1 from public.players where id = pid and tournament_id = p_tid) then
      raise exception '大会に登録されていない参加者が含まれています';
    end if;
    if exists (select 1 from public.chips where tournament_id = p_tid and player_id = pid) then
      if is_admin then
        update public.chips set count = cnt, updated_at = now()
         where tournament_id = p_tid and player_id = pid;
        updated := updated + 1;
      else
        skipped := skipped || to_jsonb(pid);
      end if;
    else
      insert into public.chips (tournament_id, player_id, count) values (p_tid, pid, cnt);
      inserted := inserted + 1;
    end if;
  end loop;
  if inserted + updated > 0 then
    perform private.bump(p_tid);
  end if;
  return jsonb_build_object('inserted', inserted, 'updated', updated, 'skipped', skipped);
end $$;

-- ---------------------------------------------------------------------
-- 公開関数（RPC）：主催者向け（パスフレーズ必須）
-- ---------------------------------------------------------------------
create or replace function public.verify_admin(p_tid text, p_pass text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.check_admin(p_tid, p_pass);
  return true;
end $$;

create or replace function public.admin_update_game(
  p_tid text, p_pass text, p_game_id uuid, p_round text, p_table text, p_results jsonb
) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.check_admin(p_tid, p_pass);
  update public.games
     set round_label = left(btrim(private.clean_text(p_round)), 40),
         table_label = left(btrim(private.clean_text(p_table)), 40),
         updated_at = now()
   where id = p_game_id and tournament_id = p_tid;
  if not found then
    raise exception '対局が見つかりません';
  end if;
  perform private.save_results(p_tid, p_game_id, p_results);
  perform private.bump(p_tid);
end $$;

create or replace function public.admin_delete_game(p_tid text, p_pass text, p_game_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.check_admin(p_tid, p_pass);
  delete from public.games where id = p_game_id and tournament_id = p_tid;
  perform private.bump(p_tid);
end $$;

create or replace function public.admin_delete_chip(p_tid text, p_pass text, p_player_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.check_admin(p_tid, p_pass);
  delete from public.chips where tournament_id = p_tid and player_id = p_player_id;
  perform private.bump(p_tid);
end $$;

create or replace function public.admin_rename_player(p_tid text, p_pass text, p_player_id uuid, p_name text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare nm text := btrim(private.clean_text(p_name));
begin
  perform private.check_admin(p_tid, p_pass);
  if nm = '' or char_length(nm) > 40 then
    raise exception '名前は1〜40文字で入力してください';
  end if;
  if exists (select 1 from public.players where tournament_id = p_tid and name = nm and id <> p_player_id) then
    raise exception '同じ名前の参加者がすでにいます';
  end if;
  update public.players set name = nm where id = p_player_id and tournament_id = p_tid;
  perform private.bump(p_tid);
end $$;

create or replace function public.admin_delete_player(p_tid text, p_pass text, p_player_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.check_admin(p_tid, p_pass);
  if exists (select 1 from public.game_results where player_id = p_player_id) then
    raise exception 'この参加者には対局記録があるため削除できません。先に対局を削除してください';
  end if;
  delete from public.chips where tournament_id = p_tid and player_id = p_player_id;
  delete from public.players where id = p_player_id and tournament_id = p_tid;
  perform private.bump(p_tid);
end $$;

create or replace function public.admin_update_tournament(
  p_tid text, p_pass text, p_name text, p_held_on date, p_rules jsonb,
  p_new_code text default null, p_new_admin_pass text default null
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb := private.validate_rules(p_rules);
  old_sp int;
begin
  perform private.check_admin(p_tid, p_pass);
  if char_length(btrim(coalesce(p_name, ''))) = 0 then
    raise exception '大会名を入力してください';
  end if;
  select (rules->>'startPoints')::int into old_sp from public.tournaments where id = p_tid;
  if old_sp <> (r->>'startPoints')::int
     and exists (select 1 from public.games where tournament_id = p_tid) then
    raise exception '対局が登録された後は持ち点（原点）を変更できません';
  end if;
  update public.tournaments
     set name = btrim(private.clean_text(p_name)), held_on = p_held_on, rules = r
   where id = p_tid;
  if p_new_code is not null and btrim(p_new_code) <> '' then
    update public.tournaments set code_hash = private.code_hash(p_tid, p_new_code) where id = p_tid;
  end if;
  if p_new_admin_pass is not null and p_new_admin_pass <> '' then
    if char_length(p_new_admin_pass) < 8 then
      raise exception '主催者パスフレーズは8文字以上にしてください';
    end if;
    update public.tournaments
       set admin_hash = extensions.crypt(p_new_admin_pass, extensions.gen_salt('bf', 10))
     where id = p_tid;
  end if;
  perform private.bump(p_tid);
end $$;

create or replace function public.admin_delete_tournament(p_tid text, p_pass text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.check_admin(p_tid, p_pass);
  delete from public.game_results r using public.games g where r.game_id = g.id and g.tournament_id = p_tid;
  delete from public.games where tournament_id = p_tid;
  delete from public.chips where tournament_id = p_tid;
  delete from public.players where tournament_id = p_tid;
  delete from public.tournaments where id = p_tid;
end $$;

-- ---------------------------------------------------------------------
-- 権限：ブラウザ（anon）には公開関数の実行だけを許可
-- ---------------------------------------------------------------------
revoke all on all functions in schema private from public, anon, authenticated;

revoke all on function
  public.ping(),
  public.create_tournament(text, date, jsonb, text, text),
  public.get_version(text, text),
  public.get_state(text, text),
  public.add_players(text, text, text[]),
  public.add_game(text, text, text, text, jsonb),
  public.set_chips(text, text, jsonb, text),
  public.verify_admin(text, text),
  public.admin_update_game(text, text, uuid, text, text, jsonb),
  public.admin_delete_game(text, text, uuid),
  public.admin_delete_chip(text, text, uuid),
  public.admin_rename_player(text, text, uuid, text),
  public.admin_delete_player(text, text, uuid),
  public.admin_update_tournament(text, text, text, date, jsonb, text, text),
  public.admin_delete_tournament(text, text)
from public;

grant execute on function
  public.ping(),
  public.create_tournament(text, date, jsonb, text, text),
  public.get_version(text, text),
  public.get_state(text, text),
  public.add_players(text, text, text[]),
  public.add_game(text, text, text, text, jsonb),
  public.set_chips(text, text, jsonb, text),
  public.verify_admin(text, text),
  public.admin_update_game(text, text, uuid, text, text, jsonb),
  public.admin_delete_game(text, text, uuid),
  public.admin_delete_chip(text, text, uuid),
  public.admin_rename_player(text, text, uuid, text),
  public.admin_delete_player(text, text, uuid),
  public.admin_update_tournament(text, text, text, date, jsonb, text, text),
  public.admin_delete_tournament(text, text)
to anon, authenticated;

-- 完了の目印（SQL Editor の結果欄に表示されます）
select 'セットアップ完了' as status;
