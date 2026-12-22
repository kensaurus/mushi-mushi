# Deployment runbook (maintainers)

How Mushi Mushi ships to production. This is the operator-facing companion to the
public summary at [`apps/docs/content/operating/deployment.mdx`](../apps/docs/content/operating/deployment.mdx).

There are **four deploy pipelines** plus a **manual DB migration** step. A change to one deploy pipeline never blocks the others.
**Database migrations are manual** and are never run by CI.

| Pipeline | Workflow | Trigger | Target |
| --- | --- | --- | --- |
| npm SDK packages | `.github/workflows/release.yml` | Merge Changesets version PR to `master` (usually a manual dispatch) | npm registry |
| Edge Functions | `.github/workflows/deploy-edge-functions.yml` | Push to `master` touching `packages/server/supabase/functions/**` (changed functions only), nightly (all) | Supabase Edge |
| Admin console SPA | `.github/workflows/deploy-admin.yml` | Push to `master` touching `apps/admin/**` | S3 + CloudFront |
| Docs site | `.github/workflows/deploy-docs.yml` | Push to `master` touching `apps/docs/**` | S3 + CloudFront |
| Hosted MCP proxy | `.github/workflows/deploy-hosted-mcp.yml` | Push touching hosted MCP assets | CloudFront (`/hosted-mcp/`) |
| Testers portal | `.github/workflows/deploy-testers.yml` | Push touching `apps/testers/**` or `packages/brand/**` | S3 + CloudFront |
| DB migrations | — (no workflow) | Manual `supabase db push` | Postgres |

---

## 1. npm SDK release (Changesets + OIDC)

Published packages: `core`, `web`, `react`, `vue`, `svelte`, `angular`,
`react-native`, `capacitor`, `cli`, `mcp`, `node`, `launcher`, and the `plugin-*`
constellation. Ignored (never published): `server`, `admin`, `docs`, `agents`,
`verify`, `brand`, `testers`, `e2e-dogfood`.

Authentication is **OIDC Trusted Publishers** + Sigstore provenance
(`NPM_CONFIG_PROVENANCE=true`). `NPM_TOKEN` is only used to bootstrap brand-new
packages (see §1.3).

### 1.1 Routine release

> **Release cadence ([ADR 0062](./adr/0062-release-npm-packages-once-a-week.md), accepted 2026-11-14):**
> merge the version PR once a week, on Thursday (JST), not
> after each batch of fixes. `@mushi-mushi/cli` was published 26 times from
> 2026-10-15 to 2026-11-13. Between release days the version PR stays open and
> keeps collecting changesets. Release out of band only for a security fix, a
> version that breaks installs or setup, or a bug that stops reports from being
> sent; say which in the version PR body. `release.yml` is unchanged.

1. **On the feature PR**, add a changeset for every modified published package:
   ```bash
   pnpm changeset
   ```
   Commit the generated `.changeset/*.md` file. CI's `check:changeset-orphans`
   fails a changeset that targets only ignored packages.
2. **Merge to `master`.** `release.yml` opens/updates a **"chore: version
   packages"** PR on `changeset-release/master` that bumps versions, rolls up
   per-package changelogs, and deletes consumed changesets.
3. **Wait for CI on the version PR.** If checks don't appear (bot-branch
   suppression), push an empty commit to `changeset-release/master`. If
   `check:sdk-version-matrix` fails, run `pnpm gen:sdk-version-matrix` on that
   branch and commit `apps/docs/content/sdks/index.mdx`.
4. **Merge the version PR** (on Thursday JST, see the cadence note above), and only after its
   `-next` builds soaked 48 h with the lead's sign-off ("Staged npm release" below). This is what
   publishes to `latest`.
5. **Dispatch the release if it does not auto-start within ~2 minutes** — squash
   merges attributed to `github-actions[bot]` usually suppress the `push` trigger;
   version-PR squash commits that include `[skip ci]` suppress it too:
   ```bash
   gh workflow run release.yml --ref master
   ```
6. **If the version PR shows "Required status check Build & Test is expected"**,
   push an empty commit to `changeset-release/master` with a user/PAT token (the
   bot branch does not trigger CI), wait for green, then merge.

#### Staged npm release (2026-12-05, ADR 0062 amendment)

Mushi's packages reach public users, so a version runs on Mushi's own machines
before anyone else gets it.

1. **Soak build.** Each push to `master` that changes a published package or a
   changeset (while the version PR is open) publishes what that PR would release
   as `X.Y.Z-next.<datetime>` on the `next` dist-tag (`pnpm release:next`, the
   "Publish the soak build to next" step). Nothing is committed. `latest`, `^`
   ranges and the `@1` script tag on jsDelivr never pick a prerelease, so public
   users keep the stable version. A docs-only or server-only push publishes
   nothing and does not restart the clock.
2. **Ring 0 runs it.** The release integrator installs the soak build on Mushi's
   own workers (`npm i -g @mushi-mushi/cli@next`, then restart the worker) and
   checks the console's Workers page shows that version. The console itself
   builds the SDK from the workspace, so it runs the new `core`/`web` code on
   every console deploy.
3. **Promote after 48 h**, with the lead's sign-off, only if over the soak: no
   new Sentry issue in the Mushi projects or the apps the workers serve, and no
   fix Mushi held or reverted because of the new version (Fixes > quality gate,
   Health). Promotion is merging the version PR: `release.yml` checks first that
   the newest `-next` build of every version it would publish is 48 h old
   (`scripts/npm-soak.mjs --check`) and fails before anything publishes if not.
   A new soak build pushed during the wait restarts the 48 h.
4. **Urgent fix** (a security fix, a broken install, reports not sent): set the
   repo variable `NPM_SOAK_OVERRIDE` to the reason, merge, then delete the
   variable. Say which applies in the version PR body.
5. **Roll back** a stable version by pointing `latest` at the previous one. Trusted
   publishing gives CI no dist-tag access, so a maintainer logged in to npm runs:
   `npm dist-tag add @mushi-mushi/<package>@<previous> latest`
   (`npm view @mushi-mushi/<package> dist-tags` shows both). A bad `-next`
   build needs no rollback; the next soak build replaces it.
6. **No changeset merges while a merged version waits for its soak.** `release.yml`
   publishes `latest` only when `.changeset/` holds no pending `.md` file. If the
   version PR was merged before its 48 h (the publish step refuses, as it should),
   and any changeset then lands on `master`, even an empty one, the next run
   refreshes the version PR to the following version instead, and the waiting
   version never reaches `latest`. Users who were promised that version (an
   upgrade note that names it) never get it. Until `npm view mushi-mushi
   dist-tags` shows it as `latest`, merge only changes that need no changeset,
   and keep the rest on a branch. At the end of the soak, dispatch
   `gh workflow run release.yml --ref master` and check `latest`. Do not set
   `NPM_SOAK_OVERRIDE` to get around this (2026-12-08: 1.43.0, whose note
   promises a 1.43.x before 1.44.0 drops the Experiments tables).

> **Post-release incident log (Jun 2026):** Critical SDK fixes shipped after the
> pipeline release (`cli@0.22.1`, `web@1.21.1`, `react-native@0.20.1`) — env merge,
> rewards listener idempotency, RN i18n types, Teams SSRF guards. Full write-up:
> [`docs/archive/audits-2026-06/audit-2026-06-23/post-release-critical-fixes.md`](./archive/audits-2026-06/audit-2026-06-23/post-release-critical-fixes.md).

### 1.2 What the publish job enforces

- **Node 24** (npm ≥ 11.5.1) — required for the OIDC Trusted Publisher handshake.
  Node 22 / npm 10 returns a misleading `404` when the OIDC exchange fails.
- `node scripts/check-publish-readiness.mjs` — every publishable `package.json`
  has `files` (incl. README + LICENSE), `exports`/`types`, `engines`,
  `repository.directory`, and `publishConfig.access: public`.
- `pnpm release` = `sync:community-files` → `turbo run build` → `check:publish`
  (`check-workspace-protocol.mjs` + `check-packed-tarballs.mjs`) →
  `check:migration-catalog` → `changeset publish`.
- **Post-publish:** `verify-published-tarballs.mjs` (no `workspace:*` leaked),
  `npm audit signatures` (with CDN-propagation retry), `changelog:aggregate`
  commit, and the `catalog-sync` job, which calls the `sdk-versions-cron` edge
  function with a GitHub OIDC token (no Supabase key in the workflow) so the
  `sdk_versions` table powering console freshness chips re-reads npm.
- **Signature audit flake:** if the job fails on `npm audit signatures` with
  `ETARGET` / "No matching version" immediately after publish, confirm packages
  are live (`npm view @mushi-mushi/cli version`) and GitHub releases exist — the
  failure is often CDN propagation, not a missed publish.

### 1.3 Adding a brand-new publishable package

Trusted Publisher bindings are per-package and require the package to already
exist on the registry, so a new package needs a one-time bootstrap.

1. Add `packages/<name>/` with a real `version`, `files`,
   `publishConfig.access: "public"`, `LICENSE`, and the fields enforced by
   `pnpm check:publish-readiness`.
2. `pnpm install && pnpm -r build`.
3. Mint a short-lived **granular access token** on npmjs.com (Bypass 2FA: ON,
   Read+write: all packages, 7-day expiry).
4. Bootstrap-publish (no provenance, rewrites `workspace:^` → real semver):
   ```bash
   NPM_TOKEN=npm_xxx pnpm bootstrap:new-package
   ```
5. For each printed URL, attach the **GitHub Actions** Trusted Publisher rule
   (`kensaurus/mushi-mushi`, `release.yml`, `master`) and confirm with your
   security key.
6. Revoke the bootstrap token.

From the next bump onward, that package publishes through `release.yml` with full
OIDC provenance.

### Required secrets (npm)

- `NPM_TOKEN` — granular access token, "Bypass 2FA" enabled (bootstrap path only).
- Trusted Publisher rule per package on npmjs.com → `kensaurus/mushi-mushi/.github/workflows/release.yml` on `master`.

---

## 2. Supabase Edge Functions

`deploy-edge-functions.yml` runs on push to `master` touching
`packages/server/supabase/functions/**` (or `config.toml`), and on
`workflow_dispatch` (optionally a single `function_name`). It posts each function
individually to the Supabase Management API via `scripts/deploy-edge-function.mjs`
(the same code path as a local deploy), so one failed function doesn't silently
abort the batch.

A push deploys only the functions that changed since the last successful deploy
(`scripts/edge-fns-affected.mjs`): a function whose directory changed, or one
that imports a changed `_shared/` file directly or through other local imports.
A change it cannot trace (`config.toml`, `deno.json`, a non-code `_shared/`
file, the deploy script or workflow) deploys all of them, and so does the
nightly run at 03:17 JST, the backstop for anything the diff missed.

Functions deploy in order: the ones others forward requests to go first, `api`
last. When one fails, every function that forwards to it is not deployed either
and keeps its working version, because the new one would send requests to routes
that are not there yet. The run is red and names each. Fix the cause and re-run
the workflow; `forwardTargets` in `scripts/edge-fns-affected.mjs` reads who
forwards to whom from the code.

A push or a dispatch without `ref` deploys only while its commit is still
master's tip (`scripts/edge-deploy-current.mjs`). A run that starts after master
moved on, because it sat queued or was re-run by hand, deploys nothing and says
so: it would put older functions over a newer release. The newer commit's own
push deploys it. The nightly run and a rollback dispatch with `ref` are not
affected. The diff base is the last run whose "Deploy each function" step ran,
so a skipped run never hides a change.

### Required secrets (edge functions)

```bash
gh secret set SUPABASE_ACCESS_TOKEN --body "sbp_…" --repo kensaurus/mushi-mushi
gh secret set SUPABASE_PROJECT_REF  --body "dxptnwrhwsqckaftyymj" --repo kensaurus/mushi-mushi
```

Per-function secrets (LLM keys, webhook signing secrets, etc.) are set with
`supabase secrets set` against the project ref, not in the workflow.

### Post-deploy smoke (health)

```bash
# API liveness (always-green process up)
curl -sS "$SUPABASE_URL/functions/v1/api/health"

# API readiness (DB-aware — prefer this for "is the stack usable?")
curl -sS "$SUPABASE_URL/functions/v1/api/health/ready"

# Standalone healthz edge function (no JWT; cheap DB probe)
curl -sS "$SUPABASE_URL/functions/v1/healthz"
# → {"status":"ok","db":"ok","version":"…"}  (or "degraded" if DB probe fails)
```

---

## 3. Admin console SPA

`deploy-admin.yml` builds the Vite SPA and syncs it to S3 (`kensaur.us-mushi-mushi`,
`ap-northeast-1`) behind CloudFront at `mushi.kensaur.us`. Immutable
assets get a long cache; HTML is no-cache. Sourcemaps are uploaded to Sentry and
then deleted from `dist` so the public bucket never serves them.

### Required secrets (admin)

`AWS_ROLE_ARN` — GitHub OIDC role (no long-lived IAM keys in this repo):

```
arn:aws:iam::590715976857:role/github-actions-mushi-mushi-deploy
```

Trust: GitHub OIDC provider `token.actions.githubusercontent.com`, audience
`sts.amazonaws.com`, subject `repo:kensaurus/mushi-mushi:*`. Permissions:
customer-managed policy `GitHubActionsS3CloudFrontDeploy` (S3 bucket
`kensaur.us-mushi-mushi`, CloudFront distribution `E246VQ1C9QYZVB`, CloudFront
Functions).

Also required: `CLOUDFRONT_DISTRIBUTION_ID`, `VITE_SUPABASE_URL`,
`VITE_SUPABASE_ANON_KEY`, `VITE_CLOUD_SUPABASE_ANON_KEY` (cloud anon JWT for
`apps/admin/src/lib/env.ts` — CI fails the build if unset), `VITE_SENTRY_DSN`,
`SENTRY_AUTH_TOKEN`.

> **Other repos:** The IAM user `github-actions-deploy` and its access key still
> exist in AWS for other `kensaurus/*` repositories. Only `mushi-mushi` migrated
> to OIDC; deleting the IAM user would break those repos.

One-time setup script (for additional repos): `scripts/setup-aws-github-oidc.mjs`.

---

## 4. Docs site

`deploy-docs.yml` builds the Nextra static export (`basePath /mushi-mushi/docs`)
and syncs it to the same S3 bucket under the `mushi-mushi/docs` prefix. The
CloudFront Functions for clean-URL routing are created on first run and updated
idempotently on every subsequent run.

### Required secrets (docs)

`AWS_ROLE_ARN` (same OIDC role as admin — see §3), `CLOUDFRONT_DISTRIBUTION_ID`.

> The docs build is also a gate in `release.yml` (`pnpm build`). If you change the
> MCP catalog, regenerate the reference and commit it:
> `pnpm gen:mcp-tools-doc && pnpm check:onboarding-drift`.

---

## 5. Database migrations (manual)

Migrations are **never** run by CI. Apply them deliberately, **before** deploying
any edge function or SDK release that depends on the new schema, so the live
backend is never behind the code that calls it:

```bash
SUPABASE_ACCESS_TOKEN=… pnpm check:migration-ledger   # must exit 0 before the push
supabase db push
```

Apply repo migrations with `supabase db push` only. The Supabase MCP
`apply_migration` tool records the apply time as the version, not the file's
(supabase/mcp#241), so the ledger stops matching the files and the next push
refuses or offers a repair that can re-run SQL. If SQL was applied any other
way, run `pnpm check:migration-ledger`: it prints the
`supabase migration repair` commands that put the ledger back on the files'
versions. The ledger was last reconciled on 2026-11-01 (546 files, 546 rows).

Verify the change landed (e.g. via the Supabase MCP `list_tables` / `pg_proc`
lookups or a `SET ROLE` smoke test) and check `get_advisors` for new ERROR-level
findings before declaring the deploy done.

**GraphQL exposure advisors (policy).** `pg_graphql_anon_table_exposed` is
fixed per table: revoke `anon`. `pg_graphql_authenticated_table_exposed`
(about 217 tables, aggregated) is accepted for every table members read under
RLS: it keeps `GRANT SELECT … TO authenticated` plus a member policy such as
`private.is_project_member(project_id)`, and RLS decides the rows (see
`20260527020000` section 6 and ADR 0073 decision 1). Such a table grants
`authenticated` SELECT only, never INSERT, UPDATE, DELETE or TRUNCATE (RLS does
not cover TRUNCATE). A table only the service role touches revokes both
roles, which also removes it from the GraphQL schema (`migration_progress`,
`llm_run_reservations`). New tables pick one of the two in their migration.

**Jul 2026 reliability trio** (CLI auth + SDK config + backend hardening — see
[`docs/operators/sdk-reliability-overhaul.md`](operators/sdk-reliability-overhaul.md)):

| Migration | Purpose |
| --- | --- |
| `20260702015655_cli_auth_two_phase_claim.sql` | Two-phase CLI token claim + `client_id` |
| `20260702034746_request_idempotency_restrict_member_read.sql` | Drop member read on idempotency cache (secret exposure) |
| `20260702035407_scoped_rate_limits_generalize_actor.sql` | Generalize rate-limit actor column (IP-derived IDs) |

---

## 6. Backup, PITR, and data-integrity runbook

### 6.1 Backups on the hosted project

What the hosted project has today (checked 2026-12-02):

- **Daily backups.** Supabase backs up every Pro, Team and Enterprise project
  once a day. "Pro Plan projects can access the last 7 days of daily backups"
  ([Supabase backups docs](https://supabase.com/docs/guides/platform/backups),
  read 2026-12-02). The hosted project is on Pro, so the newest backup can be
  up to a day old, and the oldest is 7 days back.
- **Point-in-time recovery (PITR) is off.** PITR is **not** included in Pro.
  It is a paid add-on: "Pro, Team and Enterprise Plan projects can enable PITR
  as an add-on" (same page). Whether to buy it is an open owner decision.
- **Storage is not in the backups.** "Database backups do not include objects
  you store via the Storage API" (same page). Screenshots and replays in
  Storage need their own copy.

PITR must be active before any data-destructive operation (retention sweeps,
schema drops, large deletes):

1. Open **Supabase Dashboard → Project → Database → Backups → Point in Time**.
2. Confirm PITR shows as **Enabled** with a recovery window of ≥ 7 days.
3. If PITR is not enabled, turn on the PITR add-on. Turning PITR on stops the
   daily backups, so keep an off-platform `pg_dump` copy as well.

> **Status, 2026-12-02: this gate is not met.** PITR is off on the hosted
> project, and whether to buy the add-on is an open owner decision. Until it is
> decided, confirm under **Database → Backups** that the newest daily backup
> finished in the last 24 hours, and take a `pg_dump` before a one-off
> destructive operation. That is a stopgap, not the control.

> **D1 gate (SOC 2 retention cron):** The `mushi-soc2-retention-sweep` pg_cron
> job (installed by migration `20260418001300_soc2_readiness.sql`) permanently
> deletes `reports` and `audit_logs` rows according to `project_retention_policies`,
> daily at 03:30 UTC. **PITR must be confirmed active before this cron runs in
> production.** If PITR is not enabled, a runaway retention window can only be
> undone to the last daily backup, which loses every change since that backup.
>
> **Status, 2026-12-02:** the cron is running in production with daily backups
> only and PITR off. The gate is not met. Either the owner turns on PITR, or
> records a decision to accept running on daily backups (recovery point up to
> 24 hours), or the cron is paused with the command below.
>
> To verify the cron is scheduled: `SELECT jobname, schedule FROM cron.job WHERE jobname = 'mushi-soc2-retention-sweep';`
> To unschedule (pause): `SELECT cron.unschedule('mushi-soc2-retention-sweep');`
> To re-schedule after PITR is confirmed: `SELECT cron.schedule('mushi-soc2-retention-sweep', '30 3 * * *', $$SELECT public.mushi_apply_retention();$$);`

### 6.2 Restore procedure

**From a daily backup (the hosted project today):**

1. Open **Dashboard → Database → Backups** and pick the backup to restore.
2. Confirm. The project is unavailable while the restore runs, and the
   downtime grows with the database size. The dashboard shows a notification
   when it finishes.
3. Re-apply any migrations that were pushed after the backup was taken: the
   backup restores the database as it was, without later DDL.
4. Custom-role passwords are not in daily backups; reset them after the
   restore.
5. Verify the restored state with `information_schema` queries or
   `select_advisors(type: 'error')` via the Supabase MCP.

**From PITR (only if the add-on is turned on):**

1. Open **Dashboard → Database → Backups → Point in Time**.
2. Select the target timestamp (UTC) and confirm.
3. Re-apply any migrations pushed after the restore point (PITR restores data,
   not new DDL), then verify as above.

### 6.3 Migration safety policy

- **Never** write `DELETE FROM <table>` or `TRUNCATE <table>` without a
  `WHERE` clause in a migration file. CI enforces this via
  `scripts/check-destructive-migrations.mjs`.
- Run `node scripts/check-destructive-migrations.mjs` before merging any PR that
  touches `packages/server/supabase/migrations/`.
- Confirm the PITR window (§6.1) before running any migration that installs a
  retention cron or bulk-deletes data. While PITR is off (§6.1 status), take a
  `pg_dump` first.

---

## Pre-release checklist

- [ ] `pnpm build && pnpm typecheck && pnpm lint && pnpm test` green locally.
- [ ] `pnpm check:publish-readiness` and `pnpm check:changeset-orphans` pass.
- [ ] A changeset exists for every modified published package.
- [ ] Any new/changed SQL migration has been applied to the target project and
      verified.
- [ ] `pnpm changelog:check` is in sync.
- [ ] **If the migration adds a retention cron or bulk delete:** confirm
      PITR is active (§6.1) before enabling the cron in production.
