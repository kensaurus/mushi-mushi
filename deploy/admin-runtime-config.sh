#!/bin/sh
# FILE: deploy/admin-runtime-config.sh
# PURPOSE: Runs from nginx's /docker-entrypoint.d before nginx starts. When
#          MUSHI_PUBLIC_URL and SUPABASE_ANON_KEY are set, writes
#          /runtime-config.js so one published image serves any domain
#          (deploy/selfhost). Unset (deploy/docker-compose.yml bakes VITE_* as
#          build args), the empty default from apps/admin/public stays.
#          MUSHI_SERVER_NAME (optional) stands beside "Mushi Mushi" on the
#          sign-in and approval pages, in the browser tab and in the installed
#          app. Safe to run again when a container restarts.
set -eu
url=${MUSHI_PUBLIC_URL:-}
key=${SUPABASE_ANON_KEY:-}
if [ -z "$url" ] || [ -z "$key" ]; then
  exit 0
fi
url=${url%/}
root=${MUSHI_ADMIN_ROOT-/usr/share/nginx/html}
# Without the characters that would end a JSON string.
name=$(printf '%s' "${MUSHI_SERVER_NAME:-}" | tr -d '"\\\001-\037')
esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
cat > "$root/runtime-config.js" <<JS
window.__MUSHI_RUNTIME_CONFIG__ = {
  "instanceType": "self-hosted",
  "serverName": "$name",
  "supabaseUrl": "$(esc "$url")",
  "supabaseAnonKey": "$(esc "$key")",
  "apiUrl": "$(esc "$url")/functions/v1/api",
  "mcpHttpUrl": "$(esc "$url")/functions/v1/mcp"
};
JS
if [ -n "$name" ] && [ -f "$root/manifest.webmanifest" ]; then
  # `&` and `|` mean something to sed. A phone cuts the short name, so the server's name leads there.
  safe=$(printf '%s' "$name" | sed -e 's/[&|]/\\&/g')
  sed -e "s|\"name\": *\"Mushi Mushi[^\"]*\"|\"name\":\"Mushi Mushi · $safe\"|" \
      -e "s|\"short_name\": *\"[^\"]*\"|\"short_name\":\"$safe Mushi\"|" \
      "$root/manifest.webmanifest" > "$root/manifest.tmp"
  cat "$root/manifest.tmp" > "$root/manifest.webmanifest"
  rm "$root/manifest.tmp"
fi
echo "mushi-admin: console configured for $url"
