#!/usr/bin/env bash
# ローカル PostgreSQL で schema.sql を検証する（CI でも使用）
set -euo pipefail
cd "$(dirname "$0")/../.."
PSQL=${PSQL:-psql}
DB=${DB:-mjtest}

$PSQL -v ON_ERROR_STOP=1 -q -d postgres -c "drop database if exists $DB" -c "create database $DB"
$PSQL -v ON_ERROR_STOP=1 -q -d $DB <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema public to anon, authenticated;
SQL
# 2回流しても失敗しないこと（冪等性）
$PSQL -v ON_ERROR_STOP=1 -q -d $DB -f supabase/schema.sql >/dev/null
$PSQL -v ON_ERROR_STOP=1 -q -d $DB -f supabase/schema.sql >/dev/null
$PSQL -v ON_ERROR_STOP=1 -q -d $DB -o /dev/null -f tests/sql/test.sql
$PSQL -v ON_ERROR_STOP=1 -q -d $DB -o /dev/null -f tests/sql/attack.sql
echo "SQL tests passed"
