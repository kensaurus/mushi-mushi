#!/usr/bin/env bash
# Concurrent writers to one project's audit chain (ADR 0090).
#   DATABASE_URL=postgres://... bash packages/server/supabase/tests/audit_trail_concurrency.sh
# Needs a project row to write against: PROJECT_ID (and an ACTOR_ID uuid).
# Five sessions write 1,250 rows at once; the chain must have no gap, no
# duplicate seq, and audit_log_verify must report it intact.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
: "${PROJECT_ID:?set PROJECT_ID to an existing project id}"
ACTOR_ID="${ACTOR_ID:-00000000-0000-0000-0000-000000000000}"
PSQL=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1)

before=$("${PSQL[@]}" -At -c "select coalesce(max(chain_seq), 0) from public.audit_logs where project_id = '$PROJECT_ID'")

for w in 1 2 3 4; do
  {
    echo "set role service_role;"
    for i in $(seq 1 250); do
      echo "insert into public.audit_logs (project_id, actor_id, actor_type, action, resource_type, metadata) values ('$PROJECT_ID', '$ACTOR_ID', 'system', 'settings.updated', 'concurrency_test', '{\"w\":$w,\"i\":$i}');"
    done
  } | "${PSQL[@]}" >/dev/null &
done
{
  echo "set role service_role;"
  for i in $(seq 1 25); do
    echo "begin; insert into public.audit_logs (project_id, actor_id, actor_type, action, resource_type) select '$PROJECT_ID', '$ACTOR_ID', 'system', 'settings.updated', 'concurrency_test' from generate_series(1, 10); commit;"
  done
} | "${PSQL[@]}" >/dev/null &
wait

read -r intact last_seq problem < <("${PSQL[@]}" -At -F ' ' -c "select intact, last_seq, coalesce(problem, '-') from public.audit_log_verify('$PROJECT_ID')")
expected=$((before + 1250))
if [ "$intact" != "t" ] || [ "$last_seq" != "$expected" ]; then
  echo "FAIL: intact=$intact last_seq=$last_seq (expected $expected) problem=$problem"
  exit 1
fi
echo "audit_trail_concurrency.sh: 1250 concurrent rows, chain intact through seq $last_seq"
