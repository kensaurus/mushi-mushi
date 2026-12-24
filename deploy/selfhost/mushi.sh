#!/bin/sh
# Day-to-day commands for a self-hosted Mushi Mushi (run from the install folder).
#
#   sh mushi.sh status                 health of every service and the API
#   sh mushi.sh up | down | logs [svc] start, stop, follow logs
#   sh mushi.sh add-user EMAIL [PASS]  create a confirmed account (sign-up is closed)
#   sh mushi.sh backup                 stop the database ~10 s and archive it,
#                                      file storage and .env into backups/
#   sh mushi.sh restore FILE           put a backup back (replaces current data)
#   sh mushi.sh update [VERSION]       back up, pull images, restart; migrations
#                                      apply on start. VERSION: latest (weekly), a
#                                      release such as 1.37.2-selfhost.3, or sha-xxxxxxx
#   sh mushi.sh https DOMAIN           serve on https://DOMAIN with Caddy (auto TLS)
#   sh mushi.sh llm URL MODEL [EMBED]  use any OpenAI-compatible endpoint and model
#                                      (Ollama, vLLM, NVIDIA NIM, OpenRouter, ...)
#   sh mushi.sh push-keys EMAIL        let this server send notices to phones and browsers
#                                      (makes the keys once; EMAIL is for the push services)
#   sh mushi.sh secrets                print the URLs and keys you need
set -eu

cd "$(dirname "$0")"
[ -f .env ] || { echo "mushi.sh: no .env here; run install.sh first" >&2; exit 1; }

env_get() { sed -n "s/^$1=//p" .env | tail -1; }
set_env() {
  if grep -q "^$1=" .env; then sed -i.bak "s|^$1=.*|$1=$2|" .env && rm -f .env.bak; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
# Supabase's example settings hold a made-up OpenAI key ("sk-proj-" and only x); an install that kept it has
# no key. With your own model server "local" takes its place: the server calls a model only with some key.
# deploy/edge/main/settings.ts has the same rule for servers whose copy of this script is older.
drop_example_key() {
  env_get OPENAI_API_KEY | tr -d "\"' \r" | grep -Eq '^sk-proj-x+$' || return 0
  if [ -n "$(env_get OPENAI_BASE_URL | tr -d "\"' \r")" ]; then
    set_env OPENAI_API_KEY local
    echo "OPENAI_API_KEY was Supabase's example, not a key. It is \"local\" now; your model server is used as before."
  else
    set_env OPENAI_API_KEY ''
    echo "OPENAI_API_KEY was Supabase's example, not a key. This server now runs without an OpenAI key: put your own in .env, then run: sh mushi.sh up"
  fi
}
gw() { printf 'http://127.0.0.1:%s' "$(env_get API_GW_HTTP_PORT | sed 's/^$/8000/')"; }
# A small image with tar that is always present: the migrator this install runs.
tools() { TOOLS_IMAGE="$(env_get MUSHI_IMAGE_PREFIX | sed 's|^$|ghcr.io/kensaurus/mushi-mushi|')-migrate:$(env_get MUSHI_VERSION | sed 's/^$/latest/')"; }

cmd=${1:-help}
[ $# -gt 0 ] && shift

case "$cmd" in
  up) drop_example_key; docker compose up -d --wait ;;
  down) docker compose down ;;
  logs) docker compose logs -f --tail 100 "$@" ;;

  status)
    docker compose ps --format 'table {{.Service}}\t{{.Status}}'
    migrate=$(docker compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' mushi-migrate 2>/dev/null || true)
    printf '\nmigrations: %s\n' "${migrate:-not run}"
    printf 'api health: '
    curl -fsS --max-time 60 "$(gw)/functions/v1/api/health/ready" || printf 'NOT READY'
    printf '\nconsole:    '
    curl -fsS --max-time 5 -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$(env_get MUSHI_PORT | sed 's/^$/3000/')/healthz" || echo 'NOT RESPONDING'
    ;;

  add-user)
    email=${1:?usage: sh mushi.sh add-user EMAIL [PASSWORD]}
    pass=${2:-$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)}
    key=$(env_get SERVICE_ROLE_KEY)
    body=$(printf '{"email":"%s","password":"%s","email_confirm":true}' "$email" "$pass")
    code=$(curl -sS -o /tmp/mushi-add-user.$$ -w '%{http_code}' -X POST "$(gw)/auth/v1/admin/users" \
      -H "apikey: $key" -H "Authorization: Bearer $key" -H 'Content-Type: application/json' -d "$body")
    if [ "$code" != 200 ]; then cat /tmp/mushi-add-user.$$ >&2; rm -f /tmp/mushi-add-user.$$; echo >&2; exit 1; fi
    rm -f /tmp/mushi-add-user.$$
    printf 'Created %s\nPassword: %s\n' "$email" "$pass"
    ;;

  backup)
    mkdir -p backups
    out="backups/mushi-$(date +%Y%m%d-%H%M%S).tar.gz"
    echo "Stopping the database for a consistent copy..."
    # Whatever happens below, start everything again.
    trap 'docker compose up -d --wait >/dev/null 2>&1 || echo "mushi.sh: restart failed; run: sh mushi.sh up" >&2' EXIT
    docker compose stop mushi-caddy functions mushi-admin storage realtime auth rest supavisor db >/dev/null
    # The data folder belongs to the database container's user, so archive it
    # as root from the migrator image (always on this machine; no extra pull).
    tools
    docker run --rm --user 0 --entrypoint tar -v "$(pwd):/mushi" -w /mushi "$TOOLS_IMAGE" \
      czf "$out" volumes/db/data volumes/storage .env .supabase-version
    chmod 600 "$out" 2>/dev/null || true
    echo "Backup: $out ($(du -h "$out" | cut -f1)). It contains your secrets (.env): copy it off this machine and keep it private."
    ;;

  restore)
    file=${1:?usage: sh mushi.sh restore backups/mushi-YYYYMMDD-HHMMSS.tar.gz}
    [ -f "$file" ] || { echo "no such file: $file" >&2; exit 1; }
    printf 'This replaces the current database and files with %s. Type "restore" to go on: ' "$file"
    read -r answer
    [ "$answer" = restore ] || { echo "Stopped."; exit 1; }
    tools
    docker compose down >/dev/null
    docker run --rm --user 0 --entrypoint sh -v "$(pwd):/mushi" -w /mushi "$TOOLS_IMAGE" -c \
      "rm -rf volumes/db/data volumes/storage && tar xzf '$file'"
    # The backup brings its own .env.
    drop_example_key
    docker compose up -d --wait
    echo "Restored from $file."
    ;;

  update)
    version=${1:-latest}
    sh "$0" backup
    drop_example_key
    set_env MUSHI_VERSION "$version"
    docker compose pull --quiet
    docker compose up -d --wait
    echo "Updated to $version. Supabase's own services: see https://supabase.com/docs/guides/self-hosting/updating (sh update.sh)."
    ;;

  https)
    domain=${1:?usage: sh mushi.sh https mushi.example.com}
    url="https://$domain"
    set_env MUSHI_DOMAIN "$domain"
    set_env MUSHI_SITE_ADDRESS "$domain"
    set_env MUSHI_PUBLIC_URL "$url"
    set_env SITE_URL "$url"
    set_env SUPABASE_PUBLIC_URL "$url"
    set_env API_EXTERNAL_URL "$url/auth/v1"
    set_env ADDITIONAL_REDIRECT_URLS "$url/**"
    case "$(env_get COMPOSE_FILE)" in
      *docker-compose.https.yml*) ;;
      *) set_env COMPOSE_FILE "$(env_get COMPOSE_FILE):caddy/docker-compose.https.yml" ;;
    esac
    docker compose up -d --wait
    echo "Serving $url (Caddy is getting the certificate; DNS for $domain must point here)."
    ;;

  llm)
    url=${1:?usage: sh mushi.sh llm http://host.docker.internal:11434/v1 MODEL [EMBEDDING_MODEL]}
    model=${2:?usage: sh mushi.sh llm URL MODEL [EMBEDDING_MODEL]  (MODEL: a name your server serves)}
    url=${url%/}
    drop_example_key >/dev/null
    key=$(env_get OPENAI_API_KEY)
    case "$url" in
      http://*)
        # Your own server: no key needed, but the OpenAI path runs only with one set.
        [ -n "$key" ] || { key=local; set_env OPENAI_API_KEY local; }
        set_env MUSHI_ALLOW_PRIVATE_LLM_BASE_URL true
        ;;
      https://*)
        # A hosted provider (NVIDIA NIM, OpenRouter, Groq, ...) needs its key.
        if [ -z "$key" ] || [ "$key" = local ]; then
          echo "mushi.sh: put your provider's key in .env as OPENAI_API_KEY=..., then run this again." >&2
          exit 1
        fi
        # Any https provider works: the operator's own OPENAI_BASE_URL is trusted.
        set_env MUSHI_ALLOW_PRIVATE_LLM_BASE_URL false
        ;;
      *) echo "mushi.sh: URL must start with http:// or https://" >&2; exit 1 ;;
    esac
    set_env OPENAI_BASE_URL "$url"
    set_env MUSHI_OPENAI_MODEL "$model"
    set_env MUSHI_OPENAI_EMBEDDING_MODEL "${3:-}"
    docker compose up -d --wait functions >/dev/null 2>&1 || { echo "mushi.sh: the functions did not restart; see: sh mushi.sh logs functions" >&2; exit 1; }
    printf 'Chat model: %s at %s\n' "$model" "$url"
    # Ask from a container, as the functions do (host.docker.internal is the host).
    tools
    models=$(docker run --rm --add-host host.docker.internal:host-gateway --entrypoint wget "$TOOLS_IMAGE" \
      -q -T 15 --header "Authorization: Bearer $key" -O - "$url/models" 2>/dev/null || true)
    if [ -z "$models" ]; then
      echo "Could not list $url/models from a container: check the URL, the key, and that the server listens beyond 127.0.0.1 (Ollama on Linux: OLLAMA_HOST=0.0.0.0)." >&2
    elif printf '%s' "$models" | grep -qF "\"$model\""; then
      echo "The server answers and serves $model. New reports are diagnosed with it."
    else
      echo "The server answers but does not list $model. Check the name (Ollama: ollama pull $model first)." >&2
    fi
    ;;

  push-keys)
    # install.sh calls this with --no-restart, before the first start.
    contact=${1:-}
    have=; [ -z "$(env_get VAPID_PUBLIC_KEY)" ] || [ -z "$(env_get VAPID_PRIVATE_KEY)" ] || have=1
    if [ -n "$have" ] && [ -n "$(env_get VAPID_SUBJECT)" ]; then
      echo "This server has its keys already. Nothing changed."
      exit 0
    fi
    case "$contact" in
      https://*) subject=$contact ;;
      *[!A-Za-z0-9.@_+-]*) echo "mushi.sh: not an email address: $contact" >&2; exit 1 ;;
      ?*@?*.?*) subject="mailto:$contact" ;;
      *) echo "usage: sh mushi.sh push-keys you@example.com  (Apple, Google and Mozilla see this address when a notice misbehaves)" >&2; exit 1 ;;
    esac
    # Keys that exist stay, also when only the address is missing.
    if [ -z "$have" ]; then
      b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
      # One P-256 key pair in the form Web Push uses: the 65-byte public point and the 32-byte private number.
      pem=$(openssl ecparam -name prime256v1 -genkey -noout)
      public=$(printf '%s\n' "$pem" | openssl ec -pubout -outform DER 2>/dev/null | tail -c 65 | b64url)
      private=$(printf '%s\n' "$pem" | openssl ec -outform DER 2>/dev/null | tail -c +8 | head -c 32 | b64url)
      [ ${#public} -eq 87 ] && [ ${#private} -eq 43 ] || { echo "mushi.sh: openssl did not make a usable key" >&2; exit 1; }
      set_env VAPID_PUBLIC_KEY "$public"
      set_env VAPID_PRIVATE_KEY "$private"
    fi
    set_env VAPID_SUBJECT "$subject"
    grep -q VAPID_PUBLIC_KEY docker-compose.mushi.yml || {
      echo "The keys are in .env, but this install's docker-compose.mushi.yml is older and does not pass them on." >&2
      echo "Add these lines under functions, environment, then run: sh mushi.sh up" >&2
      for n in PUBLIC_KEY PRIVATE_KEY SUBJECT; do printf '      VAPID_%s: ${VAPID_%s:-}\n' "$n" "$n" >&2; done
      exit 1
    }
    [ "${2:-}" = --no-restart ] && exit 0
    docker compose up -d --wait functions >/dev/null 2>&1 || { echo "mushi.sh: the functions did not restart; see: sh mushi.sh logs functions" >&2; exit 1; }
    echo "This server can send notices now. Turn them on in the console, on each phone or browser."
    case "$(env_get MUSHI_PUBLIC_URL)" in https://*) ;; *) echo "A phone takes them only from an https address: sh mushi.sh https <domain>" ;; esac
    ;;

  secrets)
    printf 'Public URL:        %s\n' "$(env_get MUSHI_PUBLIC_URL)"
    printf 'API (SDK/CLI/MCP): %s/functions/v1/api\n' "$(env_get MUSHI_PUBLIC_URL)"
    printf 'Public anon key:   %s\n' "$(env_get ANON_KEY)"
    printf 'Studio:            %s (ssh -L 8000:127.0.0.1:8000 this-server), user %s\n' "$(gw)" "$(env_get DASHBOARD_USERNAME)"
    printf 'Studio password:   %s\n' "$(env_get DASHBOARD_PASSWORD)"
    ;;

  *) sed -n '2,18p' "$0" ;;
esac
