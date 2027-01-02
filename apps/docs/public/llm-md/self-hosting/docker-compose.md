# Docker (one-command install)

Source: https://kensaur.us/mushi-mushi/docs/self-hosting/docker-compose

---
title: Docker (one-command install)
description: Run all of Mushi Mushi on your own server with one command, no Supabase account. Closed sign-up, HTTPS, backups and updates included.
---

# Docker

Two ways to run every service in containers, with no Supabase account:

| | One-command install | Build from source |
| --- | --- | --- |
| Command | `sh install.sh --email you@…` | `docker compose -f deploy/docker-compose.yml up --build` |
| Supabase services | [Supabase's self-host kit](https://supabase.com/docs/guides/self-hosting/docker) (pinned `self-hosted/v0.8.4`): Postgres 17, Auth, REST, **Realtime**, Storage, Studio, pooler, gateway | Postgres, Auth, REST, Storage (no Realtime, no Studio) |
| Mushi Mushi images | Pulled from GHCR (amd64, arm64) | Built on your machine |
| Console | Configured at start, any domain | URL baked in at build |
| Secrets and first account | Generated; sign-up closed, admin created | Generated; first sign-up owns the instance |
| Backups, updates, HTTPS | `sh mushi.sh backup`, `update`, `https <domain>` | By hand |
| Checked | From an empty server in CI before every image release | By hand on a clean machine (2026-11-19) |

Already have a Supabase project? The [quickstart](/self-hosting) (`selfhost up`) uses it instead of Docker.

## One-command install

  **You need:** a Linux or macOS server with Docker (Compose 2.24.4 or newer),
  `git`, `openssl` and `curl`, and about 4 GB of RAM (Supabase's minimum). On
  Windows, run it inside WSL. An AI key is optional: without one, reports are
  taken and sorted by rules; the plain-English diagnosis needs Anthropic,
  OpenAI, OpenRouter or your own OpenAI-compatible server.

### Run the installer

```bash
curl -fsSL https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/deploy/selfhost/install.sh -o install.sh
sh install.sh --email you@example.com
```

It creates `./mushi` with Supabase's kit and Mushi Mushi's layer, generates every
secret (database password, JWT secret, API keys, the internal caller secret,
the Studio password), pulls `ghcr.io/kensaurus/mushi-mushi-{edge,admin,migrate}`,
starts the stack, applies the migrations and creates your admin account. It
prints the password once. Pulling from a fork or your own registry mirror?
Add `--image-prefix registry.example.com/you/mushi-mushi` (stored as
`MUSHI_IMAGE_PREFIX` in `.env`); `--version` pins a tag instead of `latest`.

### Open the console

`http://127.0.0.1:3000`, on that machine only. On a remote server use an SSH
tunnel (`ssh -L 3000:127.0.0.1:3000 your-server`) or turn on HTTPS below.

### Add an AI key (optional)

Set one in `mushi/.env`, then run `sh mushi.sh up`:

```bash
ANTHROPIC_API_KEY=sk-ant-...
# or
OPENAI_API_KEY=sk-...
```

### HTTPS on your own domain

Point the domain's DNS at the server, open ports 80 and 443, then:

```bash
cd mushi && sh mushi.sh https mushi.example.com
```

Caddy gets and renews the certificate, and every URL setting (console, Auth
redirects, email links, the CLI sign-in link, MCP) moves to
`https://mushi.example.com`. Behind your own proxy instead (Traefik, nginx,
Cloudflare Tunnel)? Proxy to `127.0.0.1:3000` and set `MUSHI_PUBLIC_URL` and
`SITE_URL` in `.env` to your URL: the console and the API share one origin,
so one route is enough.

### Your own name (optional)

Set `MUSHI_SERVER_NAME=Acme` in `.env` and run `docker compose up -d`. The name
stands beside Mushi Mushi on the sign-in and approval pages, in the browser tab
and in the installed app, so your team can tell whose console it is.

### Notices on phones

The installer makes this server's own keys for notices on phones and browsers,
so nothing goes through Mushi Mushi. Turn them on in the console, on each
device: **Settings → Display & sidebar → Notices on your devices**. Phones and browsers take
notices only from an `https` address (or `localhost`), and an iPhone only after
you add the console to the Home Screen.

Add your own console, not ours: your server's address is its own app. Somebody who
already has the hosted app can type your address there under **My own server**, and
it opens in the browser.

An older install has no keys yet. `mushi.sh update` does not change the scripts
and compose files in your folder, so get the new `mushi.sh` first:

```bash
curl -fsSL https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/deploy/selfhost/mushi.sh -o mushi.sh
sh mushi.sh push-keys you@example.com
```

If your `docker-compose.mushi.yml` is older too, the command prints the three
lines to add to it. The address goes to Apple, Google and Mozilla, who write to it
when a notice misbehaves. Keep the keys: with new ones every device has to turn notices on again.

On Supabase, with Helm or with a build from source, make the keys with the CLI:

```bash
npx mushi-mushi@latest selfhost push-keys --contact you@example.com
```

It writes them to `push-keys.env` and prints where they go. `selfhost doctor`
has a line **Notices on phones** that says whether the server can send.

The server looks for news every five minutes, for up to 100 people at a time. With more people
than that it takes turns, and a notice can come a few minutes later.

### Any model: your own server or a hosted one

Any OpenAI-compatible endpoint works, with any model it serves: your own
server (Ollama, vLLM, LM Studio, llama.cpp) or a hosted one (NVIDIA NIM,
OpenRouter, Groq, DeepSeek, Together, a company gateway). Mushi Mushi names no model
and lists no provider: models change every few weeks, so you pick, and switch
later with the same command.

```bash
# your own server
sh mushi.sh llm http://host.docker.internal:11434/v1 <model>
# a hosted endpoint: put its key in .env as OPENAI_API_KEY=... first
sh mushi.sh llm https://integrate.api.nvidia.com/v1 <model id from the provider>
# optional third argument: an embedding model that returns 1536-dimension vectors
```

It sets `OPENAI_BASE_URL` and `MUSHI_OPENAI_MODEL` (used for every step:
filter, diagnosis, judge, fixes), turns on `MUSHI_ALLOW_PRIVATE_LLM_BASE_URL`
for an `http://` address (with a placeholder key) and off for `https://`,
restarts the functions, then asks the endpoint's `/models` from a container
and says whether your model is listed. For a different model per step, set
`MUSHI_OPENAI_MODEL_MAP` (`gpt-6-luna=small-model,gpt-6.1-terra=big-model`),
which wins over `MUSHI_OPENAI_MODEL`.

  A report holds your users' words, screenshots, and console and network
  events. Some free hosted tiers keep or train on the prompts they receive;
  read the provider's data terms before you send reports there. A model on
  your own hardware keeps them on your machine.

The model gets text only (the report, console and network events, code
context) and must answer in JSON, so pick one that follows instructions well.
Examples as of November 2026, from Ollama's library:

| GPU memory | Example | Download |
| --- | --- | --- |
| 24 GB | `qwen3.8:27b` | 18 GB |
| 16 GB | `gemma4:26b-a4b-it-qat` or `gpt-oss:20b` | 16 GB, 14 GB |
| 8–12 GB | `gemma4:12b-it-qat` | 7.2 GB |

Ollama serves a 4,096-token context unless told otherwise and cuts longer
prompts without an error. A diagnosis prompt is larger, so give the model
room: set `OLLAMA_CONTEXT_LENGTH=32768` for the Ollama server, or make a copy
of the model with a Modelfile (`FROM <model>` and `PARAMETER num_ctx 32768`,
then `ollama create <name> -f Modelfile`) and give `mushi.sh llm` that name.

On Linux, Ollama listens on `127.0.0.1` only, which containers cannot reach.
Set `OLLAMA_HOST=0.0.0.0` (and keep port 11434 closed at your firewall), or
run Ollama in Docker on the same network. Docker Desktop (macOS, Windows)
needs nothing extra.

This server-wide setting is yours, so it takes any `https://` host and, when
you turn it on, a private `http://` address. Base URLs that users store with
their own keys in the console stay limited to a list of known https providers
(add hosts with `MUSHI_OPENAI_BASE_URL_ALLOWLIST`), so a user cannot point
the server at your internal network.

### Day to day

| Command | What it does |
| --- | --- |
| `sh mushi.sh status` | Each service's health, the migration result, API and console checks |
| `sh mushi.sh add-user EMAIL` | A confirmed account; sign-up is closed by default |
| `sh mushi.sh backup` | Stops the database about 10 s and archives it, file storage and `.env` into `backups/` |
| `sh mushi.sh restore FILE` | Puts a backup back (asks first) |
| `sh mushi.sh update [VERSION]` | Backs up, pulls `latest` or a pinned version, restarts; migrations apply on start |
| `sh mushi.sh https DOMAIN` | HTTPS with Caddy, as above |
| `sh mushi.sh llm URL MODEL` | Any OpenAI-compatible endpoint and model, as above; run again to switch |
| `sh mushi.sh push-keys EMAIL` | The keys for notices on phones, made once, as above |
| `sh mushi.sh secrets` | The URLs and keys the SDK, CLI and MCP need |

A backup contains `.env`, which holds your secrets: keep it off the server and
private. To update Supabase's own services, use the kit's `update.sh`
([guide](https://supabase.com/docs/guides/self-hosting/updating)).

**When `latest` moves.** New images come out once a week (Thursday evening,
Japan time) when anything in them changed, tagged
`<version>-selfhost.<YYYYMMDD>` and `latest`, and with every release of the
`mushi-mushi` package. Each one installs from scratch in CI before it is
pushed. `latest` does not follow every change to the code, because
`mushi.sh update` applies migrations as it starts. To stay on a version, pass
it: `sh mushi.sh update 1.37.2-selfhost.3`.

### Point your app and tools at it

```bash
npx mushi-mushi config consoleUrl https://mushi.example.com
npx mushi-mushi login --endpoint https://mushi.example.com/functions/v1/api
```

In the SDK, pass `apiEndpoint: 'https://mushi.example.com/functions/v1/api'`
(the Capacitor plugin calls it `endpoint`), or see
[which SDKs read it from the env file](/concepts/credentials#api-endpoint).
The MCP server reads `MUSHI_API_ENDPOINT`. The CLI needs https except on
`localhost`.

### Security defaults

- Every secret is generated at install; none is a default. `.env` is mode 600.
- The console binds to `127.0.0.1` (`MUSHI_BIND` changes it). Postgres, the
  pooler, the gateway and Studio bind to loopback only.
- Sign-up is closed, so strangers cannot spend your AI key. For password-reset
  and invite emails, see [Accounts and mail](#accounts-and-mail).
- Studio (Supabase's dashboard) is reached through an SSH tunnel to
  `127.0.0.1:8000`, behind `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD`.
- The database's scheduled jobs call your own functions through the internal
  gateway with a generated secret, never Mushi Mushi Cloud.
- The crawler, the synthetic checks, plugin webhooks and Jira call public
  addresses only. To reach an app, a plugin webhook or Jira inside your own network, set
  `MUSHI_ALLOW_PRIVATE_APP_HOSTS=1` in `.env` and run `docker compose up -d`.
  Give the address as an `https://` host name, not an IP address or a `.local`
  name. Everyone who can edit an app's inventory, crawler settings, plugins or
  Jira address then chooses which internal host the server calls. Reward
  webhooks call public addresses only, also with this setting. `mushi.sh update` does not change your compose files: if
  `docker-compose.mushi.yml` does not name the setting yet, add
  `MUSHI_ALLOW_PRIVATE_APP_HOSTS: ${MUSHI_ALLOW_PRIVATE_APP_HOSTS:-0}` under
  `functions`, `environment`.
- An app's own file storage has to be at a public `https://` address too. For
  storage inside your own network, set `MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT=1`
  the same way.

### What's running

```
mushi/
├── docker-compose.yml          Supabase's kit (self-hosted/v0.8.4), unchanged
├── docker-compose.mushi.yml    Mushi's layer (in COMPOSE_FILE)
├── caddy/                      the one origin, and the HTTPS layer
├── mushi.sh                    the commands above
├── run.sh, update.sh, utils/   Supabase's own helpers
└── .env                        every setting and secret
```

| Service | Notes |
| --- | --- |
| `db`, `auth`, `rest`, `realtime`, `storage`, `imgproxy`, `meta`, `supavisor`, `studio` | Supabase's kit |
| `api-gw` | The kit's gateway (`/rest/v1`, `/auth/v1`, `/functions/v1`, `/storage/v1`, `/realtime/v1`) |
| `functions` | `mushi-mushi-edge`: every Mushi Mushi function, one worker each |
| `mushi-migrate` | `deploy/db/migrate.sh`: new migrations, this install's internal URL, no plan limits; exits |
| `mushi-admin` | `mushi-mushi-admin`: the console, configured at start |
| `mushi-caddy` | The one origin on port 3000 (or 80/443 with `https`) |

The kit names its containers `supabase-*`, so it cannot share a Docker host
with another copy of the kit.

## Build from source

**Use this when** you want to build the Mushi Mushi images from your own checkout. One
Compose file in the repo runs Supabase's Postgres, Auth, PostgREST and Storage
images, every edge function in one `supabase/edge-runtime` container, the
console and Caddy. It was proved end to end on a clean machine on 2026-11-19:
578 migrations on an empty Postgres 17, sign-up, and the first-app bootstrap.

You need Docker with Compose v2, git, and either bash + openssl or Node 22+. Run
every command from the repo root.

### Generate the secrets

```bash
git clone https://github.com/kensaurus/mushi-mushi.git && cd mushi-mushi
npx mushi-mushi@latest selfhost secrets        # or: ./deploy/generate-secrets.sh
```

Both write `deploy/.env` (mode 600): a random Postgres password, JWT secret and
internal caller secret, plus the anon and service_role keys signed with that JWT
secret. Neither overwrites an existing file. For a public domain, pass it first:
`--public-url https://mushi.example.com` (or
`MUSHI_PUBLIC_URL=https://mushi.example.com ./deploy/generate-secrets.sh`).

Optional: add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to `deploy/.env`. Either
one turns on the plain-English diagnosis and fix drafts. For
[notices on phones](#notices-on-phones), pass `--push-contact you@example.com`.

You should see: `✓ Wrote …/deploy/.env (mode 600).`

### Start the stack

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

The first run builds the functions and console images and applies every
migration, so it takes a few minutes. Compose refuses to start while a required
secret is missing.

You should see: `docker compose -f deploy/docker-compose.yml ps` lists `migrate`
as exited (0) and the other services as running.

### Sign up and sign the CLI in

Open `http://localhost` (or your domain) and create an account. The first
account owns the instance. Sign-up is confirmed at once, because the stack has
no mail server. Password reset, sign-in by link and invitations send no mail
either: see [Accounts and mail](#accounts-and-mail).

```bash
npx mushi-mushi@latest config consoleUrl http://localhost
npx mushi-mushi@latest login --endpoint http://localhost/functions/v1/api
npx mushi-mushi@latest selfhost doctor
```

You should see: `OK` and `INFO` lines, exit code 0. Then create an app and press
**Send test bug** under Settings → SDK & connection.

```
deploy/docker-compose.yml
├── db              supabase/postgres 17 (+ deploy/db/roles.sql, jwt.sql on first boot)
├── auth            GoTrue
├── rest            PostgREST
├── storage         Storage API (file backend)
├── migrate         one-shot: applies the migrations, sets mushi_runtime_config, lifts plan limits
├── edge-functions  every function behind deploy/edge/main (Dockerfile.edge)
├── admin           console SPA on nginx :3000 (Dockerfile.admin, VITE_* as build args)
└── caddy           the only published port: console at /, gateway at /auth/v1, /rest/v1,
                    /storage/v1, /functions/v1; plus an internal gateway on :8000
```

- **Migrations** run in `migrate`, after Auth and Storage have created their
  schemas. Each file runs in one transaction. Applied files are recorded in
  `supabase_migrations.schema_migrations`, the ledger `supabase db push` uses,
  so running `up` again applies only new ones.
- **Cron jobs** call `http://caddy:8000`: `migrate` writes that URL and
  `MUSHI_INTERNAL_CALLER_SECRET` into `mushi_runtime_config`.
- **The functions** get `MUSHI_INSTANCE_MODE=self-hosted`, `ADMIN_BASE_URL` and
  `SUPABASE_PUBLIC_URL` = `MUSHI_PUBLIC_URL`, so `/health` says self-hosted,
  report links open your console and signed screenshot links use your public
  address.
- **Console settings** are baked in at build time. After changing
  `MUSHI_PUBLIC_URL` or the anon key, rebuild it:
  `docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build admin`.

Every variable `deploy/.env` takes is on
[Environment variables](/self-hosting/environment#docker-compose-deployenv). To
pass another function secret (say `SENTRY_DSN_SERVER`), add it to the
`edge-functions` service's `environment:` block.

**Upgrade:** `git pull`, then the same `up -d --build`. `migrate` applies only
the new migrations; the images rebuild from your checkout.

**Not included:** **Realtime** (the console's live updates need a page reload),
**email** (accounts are confirmed on sign-up; see
[Accounts and mail](#accounts-and-mail)) and **Studio** (use
`docker compose -f deploy/docker-compose.yml exec db psql -U postgres`). The
one-command install above has all three.

## Accounts and mail

Email and password always work. The console shows Google and GitHub only when
your server has them set up. "Forgot your password?", sign-in links and
invitation emails need a mail server. The console cannot tell whether a mail
went out, so it gives the same answer either way.

| | Mail server | Google and GitHub sign-in |
| --- | --- | --- |
| One-command install | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_ADMIN_EMAIL` and `SMTP_SENDER_NAME` in `.env`, then `docker compose up -d` | Turn on the provider's lines in `docker-compose.yml` ([Supabase's guide](https://supabase.com/docs/guides/self-hosting/self-hosted-oauth)) |
| From source | The same names with `GOTRUE_` in front (`GOTRUE_SMTP_HOST`, …), under `auth`, `environment` in `deploy/docker-compose.yml` | The `GOTRUE_EXTERNAL_…` names from the same guide, in the same place |
| Supabase project | **Authentication → Emails → SMTP Settings**. The built-in mail service writes only to members of your Supabase organization | **Authentication → Sign In / Providers** |

An invitation to someone who already has an account goes out through Resend:
set `RESEND_API_KEY` and `RESEND_FROM_EMAIL` for the functions.

**Without a mail server:**

- **Add a teammate:** make the account first (`sh mushi.sh add-user EMAIL`; from
  source, they sign up themselves). Then invite them under **Team → Members**
  and send them the copied link. Keep this order: an invitation sent first
  makes an account that has no password.
- **Someone forgot their password:** set a new one with your service-role key.
  The first command prints the user's ID.

```bash
docker compose exec db psql -U postgres -c "select id from auth.users where email = 'sam@example.com'"
curl -X PUT "https://mushi.example.com/auth/v1/admin/users/<user id>" \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" -d '{"password":"<new password>"}'
```

## Notes for both

- **TLS / domain**: the one-command install has `sh mushi.sh https <domain>`.
  From source, set `MUSHI_PUBLIC_URL` and `MUSHI_SITE_ADDRESS` to
  `https://your-domain`, and Caddy provisions a certificate.
- **Internal functions** (`classify-report`, `fix-worker`, `judge-batch`, …)
  check `MUSHI_INTERNAL_CALLER_SECRET` or the service-role key
  (`requireServiceRoleAuth`) inside the handler.
- **Kubernetes**: the [Helm chart](https://github.com/kensaurus/mushi-mushi/tree/master/deploy/helm)
  runs the functions and console against an existing Supabase API. Unlike the
  two Docker paths, it has not been run end to end yet.

  It is the same code either way: Mushi Mushi Cloud runs this stack, and there
  is no closed-source plus-tier. The hosted service adds only its own tuning
  data (prompts and scoring weights kept as configuration). The repo's default
  prompts give you most features; [two you turn on yourself](/self-hosting/operate#features-you-turn-on-yourself).
  See [Open source & licensing](/concepts/open-source).
