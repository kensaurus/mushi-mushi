# Operate and upgrade

Source: https://kensaur.us/mushi-mushi/docs/self-hosting/operate

---
title: Operate and upgrade
description: Keep a self-hosted Mushi Mushi healthy. The doctor, upgrades, headless bootstrap, extra cron jobs, integrations, security notes and multi-region.
---

# Operate and upgrade

**Use this page** once your server runs ([quickstart](/self-hosting) or [Docker Compose](/self-hosting/docker-compose)).

## Check health

| Where | What it checks |
| --- | --- |
| `npx mushi-mushi selfhost doctor` | The server deploy, the console address, cron URL, screenshots bucket, AI key, background jobs, notices on phones, stuck reports. Exit 0 healthy (`INFO` = optional, not set up), 2 warnings, 1 failure. `--json` for scripts |
| Console → Settings → SDK & connection | The **Self-host setup** checklist: the same checks, each with its fix |
| `GET /functions/v1/api/health` | Process up, deployed commit, `mode` |
| `GET /functions/v1/api/health/ready` | Database reachable (503 when not) |
| `GET /functions/v1/healthz` | Uptime probe that skips the API router |

## Upgrade

Supabase project:

```bash
git pull
npx mushi-mushi@latest selfhost up --yes
```

It applies only the new migrations, re-applies the runtime config and plan limits, and redeploys every function stamped with the new commit. Export `MUSHI_INTERNAL_CALLER_SECRET` first to keep the current secret; otherwise it is rotated in both places at once. Then rebuild and redeploy the console ([Host the console](/self-hosting/admin-spa)).

Docker Compose: `git pull`, then `docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build`.

### Upgrade notes

Read these before you upgrade past the version named. Each says what goes away and what to do first. Versions are the `mushi-mushi` package's (the self-host images are tagged `<version>-selfhost.<date>`).

**After 1.49.1, completing a Linear issue in Linear marks every open report linked to it fixed**, also a report that was linked before you upgraded, once you have [added the Linear webhook](/admin/integrations).

**1.43.0 removes the Experiments API.** No published Mushi Mushi SDK, CLI or MCP called it.

- These routes now answer 404: `GET` and `POST /v1/admin/experiments`, `GET /v1/admin/experiments/stats`, `GET`, `PATCH` and `DELETE /v1/admin/experiments/:id`, `POST /v1/admin/experiments/:id/variants`, `PATCH` and `DELETE /v1/admin/experiments/:id/variants/:vid`, `POST /v1/admin/experiments/:id/analyze`, `/launch` and `/stop`, and `POST /v1/sdk/experiment/assign` and `/v1/sdk/experiment/convert`. If your own code calls them, stay on 1.42.x until it stops.
- The `experiment-analyzer` function is no longer deployed. One you deployed before stays until you delete it: `npx supabase functions delete experiment-analyzer`.
- The tables `experiments`, `experiment_variants` and `experiment_assignments` stay through 1.43.x, unread. **1.44.0 drops them.** To keep their rows, export them before you upgrade to 1.44.0 or later, even if you skip 1.43:

```bash
for t in experiments experiment_variants experiment_assignments; do
  psql "$DATABASE_URL" -c "\copy public.$t to '$t.csv' csv header"
done
```

## Headless bootstrap (`MUSHI_INIT_*`)

For IaC, CI seeds and one-click deploys: create the first team, app and reporter key without clicking through the console. It mirrors [Langfuse's `LANGFUSE_INIT_*`](https://langfuse.com/docs/self-hosting).

The owner signs up in the console first: a team and an app each need a real owner account. Then set the function secrets (Compose: in `deploy/.env`):

```bash
npx supabase secrets set MUSHI_INIT_OWNER_EMAIL="you@example.com"     # required once you set a team or app
npx supabase secrets set MUSHI_INIT_ORG_NAME="My Team"                # optional: the owner's personal team otherwise
npx supabase secrets set MUSHI_INIT_PROJECT_NAME="Production"
npx supabase secrets set MUSHI_INIT_REPORTER_KEY="mushi_mystaticreporterkey123"   # stored hashed
```

`MUSHI_INIT_ORG_ID` and `MUSHI_INIT_PROJECT_ID` make it reuse an existing team or app. Then call the endpoint once, with the service-role key:

```bash
curl -X POST https://<your-ref>.supabase.co/functions/v1/api/v1/admin/bootstrap \
  -H "Authorization: Bearer <service-role key>" \
  -H "Content-Type: application/json" --data '{}'
```

It is idempotent: it skips what already exists and lists what it created and skipped. Never expose the service-role key.

## Who counts as the operator

The server-wide `GITHUB_TOKEN`, `SLACK_BOT_TOKEN` and `LANGFUSE_*` keys belong to the operator's own accounts, so they serve as an app's own GitHub, Slack or Langfuse connection only for apps owned by a user in `MUSHI_OPERATOR_USER_IDS` (comma-separated user ids). On a single-team self-host, put your own user id there, or the server-wide token serves no app. Every other app connects its own GitHub (the GitHub App, or a token on its Integrations page) and its own Slack. The pipeline's own Langfuse tracing uses the keys for every app.

The same list is the first of two switches for the features that Mushi Mushi keeps to the operator's own apps, such as a second try by a coding agent on a held low-risk fix. The second is **Get Mushi Mushi changes first**, per app, under **Safety stops**. With both on, every such feature starts on that app at once, also the ones that start paid agents. Read [what each one does and how to leave one off](/admin/safety-stops#features-that-stay-with-the-operator) first.

## Features you turn on yourself

An install lifts the plan limits and turns on most plan features. These two stay off, and the console then says that the page needs a higher plan:

| Feature | What it opens |
| --- | --- |
| `inventory_v2` | The page "What people can do" in the console, its API and the MCP tools that say "Requires inventory_v2" |
| `soc2` | **Compliance** in the console, under **Team**. The nightly `soc2-evidence` job runs on every install, with or without it |

Turn them on in your database, with the SQL editor of your Supabase project or `psql`:

```sql
update public.pricing_plans
set feature_flags = coalesce(feature_flags, '{}'::jsonb) || '{"inventory_v2": true, "soc2": true}'::jsonb;
```

Leave out the one you don't want. The server reads the plans again within a minute; then reload the console. To turn one off, run it again with `false`. An upgrade keeps your choice, unless a new migration sets the features of a plan; then run it again.

That page has one more switch, per app. The job that works out the status of each story every 5 minutes runs only for apps that have it, and the console has no control for it:

```sql
update public.project_settings set inventory_v2_enabled = true where project_id = '<app id>';
```

Once an app has an accepted inventory, an hourly job compares it with the pages people visit. When 5 or more pages are missing from it, the job asks the AI model for a new draft, on your key. It makes at most one draft an hour for the whole server, and none for an app whose last draft is still open and under 7 days old.

## Extra cron jobs

The migrations schedule the core jobs. These are extra. Use the `mushi.edge_function_post` helper (it reads the runtime config `selfhost up` writes); never `current_setting('app.settings.…')`, which is NULL on hosted Supabase, so the job fails silently every tick.

```sql
SELECT cron.schedule('mushi-judge-batch', '0 3 * * *',
  $$ SELECT mushi.edge_function_post('judge-batch', '{}'::jsonb); $$);
SELECT cron.schedule('mushi-mistake-clusterer', '0 */6 * * *',
  $$ SELECT mushi.edge_function_post('mistake-clusterer', '{}'::jsonb); $$);
SELECT cron.schedule('mushi-drift-walker', '0 3 * * *',
  $$ SELECT mushi.edge_function_post('drift-walker', '{"project_id":"YOUR_PROJECT_ID"}'::jsonb); $$);
SELECT cron.schedule('mushi-anomaly-detector', '0 * * * *',
  $$ SELECT mushi.edge_function_post('anomaly-detector', '{"project_id":"YOUR_PROJECT_ID"}'::jsonb); $$);
```

## Integrations

- **Voice**: `POST /v1/intake/voice` takes a project key with the `voice:write` scope; turn on voice intake per app first. Transcription uses the app's OpenAI key. Audio is deleted after transcription unless a retention is set.
- **Telegram**: create a bot with @BotFather, paste its token in the app's Voice intake settings, call `POST /v1/admin/telegram/setup` (it registers the webhook), mint a bind code with `POST /v1/admin/telegram/bind-code`, then send `/start <code>` to the bot.
- **Slack**: install the app from `packages/plugin-slack-app/manifest.json` after deploying `api`; Slack verifies the Events URL on save. The OAuth secrets are on [Environment variables](/self-hosting/environment#slack-oauth-optional-operator-workspace).
- **Cursor Cloud**: `autofix_agent = 'cursor_cloud'` or `mushi fix --agent cursor_cloud`, with the app's Cursor key. `agent-status-poll` polls completion; `CURSOR_USE_V0_WEBHOOK=1` uses the v0 callback into `cursor-webhook` instead.
- **GitHub cloud agent**: `autofix_agent = 'github_cloud_agent'` needs a user-to-server token (a fine-grained PAT with Agent tasks, Contents and Pull requests, or a GitHub App user token) and a Copilot plan with the coding agent on. Installation tokens are rejected by GitHub.
- **Notices on phones**: this server's own keys, from `npx mushi-mushi selfhost push-keys` (the one-command install makes them itself); see [Notices on phones](/self-hosting/docker-compose#notices-on-phones).

## Security notes

- **Only `api` should face the internet.** Internal functions (`fast-filter`, `classify-report`, `judge-batch`, …) accept only `MUSHI_INTERNAL_CALLER_SECRET` or the service-role key ([JWT verification](/self-hosting/edge-functions#jwt-verification)).
- **Screenshots** go to the private `screenshots` bucket (service role only). Never make it public; the doctor fails if it is.
- **Fix agent sandbox**: see [What runs your fixes](#what-runs-your-fixes).
- **PII scrubbing** (`_shared/pii-scrubber.ts`) redacts emails, SSNs, phone and card numbers by pattern. It is not a full DLP tool.
- **Database linter warnings** you can leave: `vector` and `pg_net` live in `public` on managed Supabase (moving them would drop every embedding column). Turn on leaked-password protection (Authentication → Sign In / Providers → Password security) and a second factor such as TOTP (Authentication → Providers) to clear the two auth warnings.
- **Screenshot capture** uses canvas/SVG serialization: cross-origin iframes, tainted canvases and strict CSPs are not captured.

## What runs your fixes

**The server's own fix worker** (`fix-worker`) runs no code from your repository and no commands. The model answers with file edits, and the worker opens a draft pull request with them through the GitHub API. So it needs no sandbox, and it drafts when `MUSHI_ALLOW_LOCAL_SANDBOX=1` is set on the functions. `selfhost up`, both Docker setups and the Helm chart set it. Without it, a fix ends as **Skipped (no sandbox)**; on a server from before that, set it once:

- Your own Supabase project: `supabase secrets set MUSHI_ALLOW_LOCAL_SANDBOX=1`, or run `selfhost up` again.
- Docker: update the Compose file, or add the line under the functions' `environment`.

Set it to `0` if this server should draft no fixes. Nothing else reads this setting.

**Cursor and GitHub cloud agents** run on the vendor's machines, under the vendor's limits. This setting doesn't apply to them.

**A coding agent on your own computer** (`mushi work`) has its own sandbox: [How local agents are isolated](/security/local-agents).

**The Node orchestrator** in `packages/agents` is for people who run fix agents in their own process. With `enableSandbox` it creates a sandbox at the app's `sandbox_provider` and records it, but the agent itself doesn't run inside it. The agent has the permissions of the process that starts it, so isolate that process yourself (Docker, gVisor, Firecracker) before you use it in production.

What the providers in `packages/agents/src/sandbox/` do with a sandbox your own code works in:

| | `e2b`, `modal`, `cloudflare` | `local-noop` |
| --- | --- | --- |
| Commands | Run at the provider. The sandbox is asked to end after 10 minutes at most | Not run: it answers as if they had worked |
| Network | A list of allowed hosts goes to the provider, with everything else to be blocked. The provider has to enforce it | None used |
| CPU, memory, disk | `modal` and `cloudflare` get 2 CPUs, 4 GB and 10 GB as a request. `e2b` uses what its template has | No limits |
| Files | Reading and writing files through the adapter is limited to `/workspace` (reading also `/usr/local/bin`). A command can reach whatever the provider's machine allows | Kept in memory, no path check |
| Production | Allowed | Refused when `NODE_ENV` is `production` |

## Multi-region (Helm, not yet proven end to end)

Deploy one [Helm chart](https://github.com/kensaurus/mushi-mushi/tree/master/deploy/helm) per region with `global.region` and `global.peerRegions`; the chart sets `MUSHI_CLUSTER_REGION` and `MUSHI_PEER_REGIONS` so reports carry the right data-residency region. Escape the comma for `--set-string` and single-quote the argument:

```bash
helm install mushi-us ./deploy/helm --namespace mushi --create-namespace \
  --set global.database.host=postgres-us.internal \
  --set global.region=us --set-string 'global.peerRegions=eu\,jp'
```

Route traffic with GeoDNS. Replication: [`docs/runbooks/region-routing-replication.md`](https://github.com/kensaurus/mushi-mushi/blob/master/docs/runbooks/region-routing-replication.md).

  Active/active write replication is not automated: `region_routing` replicates read-only, and write routing relies on GeoDNS stickiness. Cross-region write conflicts are yours to handle.
