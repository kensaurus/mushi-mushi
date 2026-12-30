#!/bin/sh
# Checks a fresh deploy/selfhost install end to end. Run from the install
# folder with the installer's log (it holds the admin password):
#   sh smoke.sh install.log
# Used by .github/workflows/publish-selfhost-images.yml before any image is pushed.
set -eu
log=${1:?usage: sh smoke.sh install.log}
port=$(sed -n 's/^MUSHI_PORT=//p' .env | tail -1)
base="http://127.0.0.1:${port:-3000}"
api="$base/functions/v1/api"
fail() { echo "smoke: $*" >&2; exit 1; }

sh mushi.sh status
curl -fsS "$base/healthz" >/dev/null || fail "console not answering"
public_url=$(sed -n 's/^MUSHI_PUBLIC_URL=//p' .env | tail -1)
cfg=$(curl -fsS "$base/runtime-config.js")
printf '%s' "$cfg" | grep -q '"instanceType": "self-hosted"' || fail "console runtime config missing"
printf '%s' "$cfg" | grep -qF "\"supabaseUrl\": \"${public_url%/}\"" || fail "console is not configured for $public_url"
printf '%s' "$cfg" | grep -q '"supabaseAnonKey": "ey' || fail "console has no public key"
curl -fsS "$api/health/ready" >/dev/null || fail "API not ready"

# Notices on phones: the key the installer made reaches the functions, and a second call keeps it.
vapid=$(sed -n 's/^VAPID_PUBLIC_KEY=//p' .env | tail -1)
[ ${#vapid} -eq 87 ] || fail "no key for phone notices in .env"
curl -fsS "$api/v1/push/vapid-public-key" | grep -qF "\"publicKey\":\"$vapid\"" || fail "the functions do not have the key for phone notices"
sh mushi.sh push-keys other@example.com | grep -q "Nothing changed" || fail "push-keys would replace the keys"

pass=$(sed -n 's/^  Password: \([^ ]*\).*/\1/p' "$log")
anon=$(sed -n 's/^ANON_KEY=//p' .env)
token=$(curl -fsS -X POST "$base/auth/v1/token?grant_type=password" \
  -H "apikey: $anon" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$(sed -n 's/^  Sign in:  //p' "$log")\",\"password\":\"$pass\"}" \
  | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
[ -n "$token" ] || fail "admin sign-in failed"

pid=$(curl -fsS -X POST "$api/v1/admin/projects" -H "Authorization: Bearer $token" -H "apikey: $anon" \
  -H 'Content-Type: application/json' -d '{"name":"Smoke"}' | sed -n 's/.*"id":"\([0-9a-f-]\{36\}\)".*/\1/p' | head -1)
[ -n "$pid" ] || fail "project not created"
key=$(curl -fsS -X POST "$api/v1/admin/projects/$pid/keys" -H "Authorization: Bearer $token" -H "apikey: $anon" \
  -H 'Content-Type: application/json' -d '{"label":"smoke"}' | sed -n 's/.*"key":"\([^"]*\)".*/\1/p')
[ -n "$key" ] || fail "API key not minted"

# With a picture: one white pixel.
png=iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
report=$(curl -fsS -X POST "$api/v1/reports" -H "X-Mushi-Api-Key: $key" -H 'Content-Type: application/json' \
  -d "{\"projectId\":\"$pid\",\"description\":\"Smoke: pay button does nothing\",\"screenshotDataUrl\":\"data:image/png;base64,$png\",\"category\":\"bug\",\"environment\":{\"url\":\"https://example.com/\",\"userAgent\":\"smoke\",\"platform\":\"smoke\",\"language\":\"en\",\"timezone\":\"UTC\",\"viewport\":{\"width\":1,\"height\":1},\"referrer\":\"\",\"timestamp\":\"$now\"},\"reporterToken\":\"smoke-0001\",\"createdAt\":\"$now\"}" \
  | sed -n 's/.*"reportId":"\([0-9a-f-]\{36\}\)".*/\1/p')
[ -n "$report" ] || fail "report not accepted"

# The picture opens at the address people use, not at a name only the containers know (_shared/public-url.ts).
shot=$(curl -fsS "$api/v1/admin/reports/$report" -H "Authorization: Bearer $token" -H "apikey: $anon" \
  | grep -o '"screenshot_url":"[^"]*"' | head -1 | cut -d '"' -f 4)
case "$shot" in "${public_url%/}"/storage/v1/*) ;; *) fail "the screenshot's link is not at $public_url" ;; esac
picture_opens() { [ "$(curl -fsS "$shot" | base64 | tr -d '\n')" = "$png" ]; }
picture_opens || fail "the screenshot does not open"

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/auth/v1/signup" -H "apikey: $anon" \
  -H 'Content-Type: application/json' -d '{"email":"stranger@example.com","password":"long-enough-1"}')
[ "$code" != 200 ] || fail "open sign-up is not closed"

docker compose exec -T db psql -U postgres -At -c \
  "select value from public.mushi_runtime_config where key = 'supabase_url'" | grep -qx 'http://api-gw:8000' \
  || fail "scheduled jobs do not call this install"

# ADR 0093, on the real schema: what signed-in people can reach without the second-step rule. A table
# without the restrictive policy, a view with its owner's rights, or a function with its owner's
# rights that does not ask session_second_step_ok itself. Same query as scripts/check-second-step-live.mjs.
open=$(docker compose exec -T db psql -U postgres -At -c \
  "select string_agg(what, ', ' order by what) from (
     select c.relname::text as what from pg_class c
      where c.relnamespace = 'public'::regnamespace and has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
        and case when c.relkind in ('r', 'p') then not c.relrowsecurity or not exists (
                        select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'second_step_required' and not p.polpermissive)
                 when c.relkind in ('v', 'm') then not coalesce(c.reloptions::text ~* 'security_invoker=(true|on)', false)
                 else false end
     union all
     select p.oid::regprocedure::text from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
        and p.proname <> 'session_second_step_ok' and p.prosrc not like '%session_second_step_ok%') q")
[ -z "$open" ] || fail "reachable without the second step: $open"

if docker compose ps --format '{{.Ports}}' | grep -q '0.0.0.0'; then fail "a port is published beyond loopback"; fi

i=0
until [ "$(docker compose exec -T db psql -U postgres -At -c "select status from public.reports where project_id = '$pid' limit 1")" = classified ]; do
  i=$((i + 1)); [ $i -ge 24 ] && fail "report was not classified"; sleep 5
done

# Backup, a change, restore: the change is gone; the report and its picture are back. Last, because it restarts everything.
sql() { docker compose exec -T db psql -U postgres -At -c "$1"; }
sh mushi.sh backup || fail "backup failed"
file=$(ls -t backups/mushi-*.tar.gz | head -1)
sql "create table public.smoke_after_backup ()" >/dev/null
echo restore | sh mushi.sh restore "$file" || fail "restore failed"
[ -z "$(sql "select to_regclass('public.smoke_after_backup')")" ] || fail "restore kept a change made after the backup"
[ -n "$(sql "select id from public.reports where id = '$report'")" ] || fail "restore lost the report"
picture_opens || fail "restore lost the screenshot"
echo "smoke: ok (sign-in, project, key, report classified, screenshot, sign-up closed, loopback only, backup and restore)"
