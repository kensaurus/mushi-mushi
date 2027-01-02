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
(`NPM_CONFIG_PROVENANCE=true`). A person stages and approves the first version
of a brand-new package (see §1.3).

### 1.1 Routine release

> **Release cadence ([ADR 0062](./adr/0062-release-npm-packages-once-a-week.md), amended 2026-12-30):**
> on demand. When something useful for users is merged, merge the version PR the
> same day, on any day. No weekly release day and no waiting time. Fixes that are
> ready together still go out together.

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
4. **Merge the version PR** once its checks are green. This is what publishes to
   `latest`.
5. **Dispatch the release if it does not auto-start within ~2 minutes** — squash
   merges attributed to `github-actions[bot]` usually suppress the `push` trigger;
   version-PR squash commits that include `[skip ci]` suppress it too:
   ```bash
   gh workflow run release.yml --ref master
   ```
6. **If the version PR shows "Required status check Build & Test is expected"**,
   push an empty commit to `changeset-release/master` with a user/PAT token (the
   bot branch does not trigger CI), wait for green, then merge.

#### Previews on `next`

- **What it is.** Each push to `master` that changes a published package or a
  changeset (while the version PR is open) publishes what that PR would release
  as `X.Y.Z-next.<datetime>` on the `next` dist-tag (`pnpm release:next`). Nothing
  is committed. `latest`, `^` ranges and the `@1` script tag on jsDelivr never pick
  a prerelease. Use it to try a risky change in a real app
  (`npm i -g @mushi-mushi/cli@next`). Nothing waits for it. While a finished version
  is not on npm yet (a release that stopped), no preview is made: it would upload
  that version as `next` too, and `latest` would stay old.
- **What a release still has to pass.** The version PR's checks, then
  `release.yml`'s own build, type check, lint, tests and package checks. After
  publishing, look at `npm view mushi-mushi dist-tags`.
- **Pending changesets hold `latest` back.** `release.yml` publishes `latest` only
  when `.changeset/` holds no pending `.md` file. If a changeset lands between the
  merge of the version PR and the publish, merge the next version PR as well.
- **Roll back** a version by pointing `latest` at the previous one. Trusted
  publishing gives CI no dist-tag access, so a maintainer logged in to npm runs:
  `npm dist-tag add @mushi-mushi/<package>@<previous> latest`
  (`npm view @mushi-mushi/<package> dist-tags` shows both).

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
  `check:migration-catalog` → `node scripts/publish-in-order.mjs`: `changeset
  publish` in three rounds. Everything else goes first. Once npm serves it, the
  CLI follows, because it starts ux and mcp through npx. Once npm serves the
  CLI, the packages that install it follow (`mushi-mushi`, `create-mushi-mushi`).
  Served means listed and with its file: on 2027-01-02 the CLI's file came about
  eight minutes after npm had accepted it. If the job stops between the rounds,
  run it again: what is on npm is skipped. That second run names only the
  packages it publishes itself, so the later steps miss the earlier rounds.
- **The publish step is red, but npm has the packages** (2027-01-02: GitHub
  refused to create one release page): do not run it again, nothing is left to
  publish. Create the missing release with `gh release create <tag>
  --verify-tag`, start `publish-mcp-registry.yml` and
  `publish-selfhost-images.yml -f version=<mushi-mushi version>` by hand, run
  `verify-published-tarballs.mjs` and `generate-release-sboms.mjs` with
  `PUBLISHED` set, and attach the SBOMs to the releases.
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

`release.yml` can't create a package. npm accepts it only through a package's
Trusted Publisher rule, and for a rule the ["package must exist"][npm-trust]. So
a person stages the first version and approves it with 2FA. No token is needed.

What npm says about [staged publishing][npm-stage] (read 2026-12-23):

> You can use staged publishing for both new and existing packages. When you
> stage a package that does not yet exist, npm publishes a placeholder version
> of the package with the version `0.0.0-stage`. This placeholder version is
> publicly available, but the staged version and its contents are not publicly
> available until a maintainer approves the staged package.

> Staged publishing requires npm CLI version 11.15.0 or later and Node version
> 22.14.0 or higher.

Node 24 brings a new enough npm; Node 22 brings npm 10. You need 2FA on your npm
account and the right to publish under `@mushi-mushi`.

1. In the pull request, add `packages/<name>/` with a real `version`, `files`,
   `publishConfig.access: "public"`, `LICENSE`, and the fields enforced by
   `pnpm check:publish-readiness`. Add a changeset for the package too.
2. When the pull request is approved, but before it is merged, build the package
   from its last commit and stage it:
   ```bash
   pnpm install --frozen-lockfile
   pnpm turbo run build --filter=@mushi-mushi/<name>
   npm login
   pnpm stage:new-packages
   ```
   It stages every package npm doesn't have yet, and fails if it staged none.
   The name is public from now on.
3. Look at what you staged. The file list must contain `dist/`:
   ```bash
   npm stage list @mushi-mushi/<name>
   npm stage download <stage-id>
   tar -tzf <downloaded file>
   ```
4. Approve it on npmjs.com → **Staged Packages** → **Approve**, or with
   `npm stage approve <stage-id>`. npm asks for 2FA. Then this must pass:
   ```bash
   node scripts/bootstrap-new-packages.mjs --check
   ```
5. Add the rule on the day you merge: npmjs.com → the package → Settings →
   Trusted publishing → GitHub Actions, `kensaurus`, `mushi-mushi`,
   `release.yml`. Leave the environment empty and tick **`npm publish`**. A new
   rule expires unless it publishes within 2 days.
6. Merge. The changeset makes that push publish a `-next` build of the package,
   which uses the rule. Check that it did:
   ```bash
   npm view @mushi-mushi/<name>@next _npmUser.trustedPublisher.oidcConfigId
   ```

From then on the package publishes through `release.yml` with provenance. The
first version has none, because it didn't come from CI.

### 1.4 Keeping the publish jobs clean

A cache entry is a file some other run wrote. If that run was compromised, the
entry unpacks into the publish job, next to the identity npm trusts. So every
job that can publish to npm or an extension marketplace:

- says `cache-mode: none`, which makes GitHub refuse it any cache access;
- asks for no cache (no cache action, no `cache:` input, no Turborepo remote cache);
- pins every action to a full commit.

`node scripts/check-publish-jobs.mjs` checks this, and `pnpm test:scripts` runs
it in CI. If it goes red, fix the workflow, not the check. Going without a cache
costs no time: setup and install took 15 s in a run that found none, and 20 to
22 s in two runs that restored one (2026-12-22 and 23).

#### Later: tie the npm rule to one job

Today's npm rule names `release.yml`, so npm accepts any job in that file that
may ask for an identity token. Naming a GitHub environment in the rule narrows
that to the publish job. Do the steps in this order; a wrong order stops
publishing. Nothing below has been done yet.

Four facts to know first ([npm][npm-tp], [GitHub][gh-env], read 2026-12-23):

- npm rules can't be edited, only added and deleted. A package can have ten.
- npm does not check a rule when you save it. A mistake shows at the next publish.
- A new rule expires unless it publishes within 2 days.
- GitHub creates an environment that doesn't exist yet, without any protection.

1. **Create the environment.** GitHub → repo → Settings → Environments → New
   environment → `npm-publish` → Configure environment. Under Deployment
   branches choose **Selected branches and tags** → Add deployment branch or tag
   rule → Branch → `master` → Add rule. Leave **Required reviewers** off: the
   job runs on every push to `master` and each run would wait for a click.
2. **Check it.** This must print `master` and nothing else:
   ```bash
   gh api repos/kensaurus/mushi-mushi/environments/npm-publish/deployment-branch-policies \
     --jq '.branch_policies[].name'
   ```
3. **Name it in the job.** In a pull request of its own, add
   `environment: npm-publish` to the `release` job in `release.yml`, and to no
   other job. Keep all npm rules as they are. Wait until a `-next` build has
   been published this way.
4. **Try one package.** Take one that the next `-next` build will publish and
   that no other package of ours depends on. Never do this between merging the
   version pull request and the stable release. On
   npmjs.com → Packages → the package → Settings → Trusted publishing → Add
   trusted publisher → GitHub Actions, fill in `kensaurus`, `mushi-mushi`,
   `release.yml`, environment `npm-publish`. Tick **`npm publish`**: new rules
   allow only `npm stage publish` otherwise. Keep the old rule for now and note the
   id npm used last:
   ```bash
   npm view <package>@next _npmUser.trustedPublisher.oidcConfigId
   ```
   Let the `-next` build publish the package within 2 days and run it again. A
   new id means npm used the new rule: delete the old one (the one without an
   environment). The same id means npm still used the old rule: compare every
   field of the new rule with this list, delete the old rule, and let one more
   `-next` build publish before the 2 days are over.
5. **Do the others** once that worked, the same way, each just before a
   `-next` build that publishes it. A package that isn't being published keeps
   its old rule, or the new one expires.

**Way back**

- After step 3: remove the `environment:` line again.
- After step 4 or 5, while the old rule is still there: delete the new one.
- After the old rule is gone, if a publish fails: add a rule for that package with
  the environment left empty and `npm publish` ticked, then publish within 2 days.
  Step 3 has shown by then that such a rule accepts the job.
- Remove the `environment:` line only when no npm rule names `npm-publish` any
  more. Delete the GitHub environment last.

Not proven, because the docs don't say: that a rule without an environment
accepts a job that has one (step 3 tests it on `-next`, before any stable
release), and which rule npm picks when two fit (step 4 shows it).

#### Later: block unknown hosts

Harden-Runner stays on `audit`. It only records which hosts a job calls. This is
the start of an allow list, from nine runs of the `release` job between
2026-12-17 and 2026-12-23, on port 443 unless noted:

| Hosts | Used for |
| --- | --- |
| `registry.npmjs.org`, `api.npmjs.org` | install, publish, package facts |
| `fulcio.sigstore.dev`, `rekor.sigstore.dev`, `tuf-repo-cdn.sigstore.dev` | provenance and its check |
| `github.com`, `api.github.com`, `raw.githubusercontent.com` | checkout, version PR, releases, icon check |
| `cdn.jsdelivr.net` | loader check after a stable release |
| the project's Supabase host | called after a stable release |
| `telemetry.vercel.com` | Turborepo telemetry; can be switched off instead |
| `results-receiver.actions.githubusercontent.com`, `run-actions-*.actions.githubusercontent.com`, `productionresultssa*.blob.core.windows.net` | GitHub's own logs and tokens |
| `hosted-compute-watchdog-*.githubapp.com` (one run) | GitHub's runner host |
| `168.63.129.16`, port 80 (five runs, process `python3.14`) | Azure's platform address; our workflow doesn't call it |

Before switching to `block`:

- Collect the list again from one stable and one `-next` release. These runs
  still used the cache, and the list covers no job but `release`.
- The names with `*` change from run to run. StepSecurity's guide shows no
  pattern support, so ask or test first, in a workflow that doesn't publish.
- Harden-Runner needs the Actions cache to set up `block`. At the version we pin
  (v2.19.0, `src/setup.ts`) it falls back to `audit` when it can't reach the
  cache, and only logs "Switching egress-policy to audit mode". With
  `cache-mode: none` that is likely. Test `block` in a job that has it, and look
  for that line.
- A host that is missing from the list can stop the release halfway.

[npm-tp]: https://docs.npmjs.com/trusted-publishers
[npm-stage]: https://docs.npmjs.com/staged-publishing
[npm-trust]: https://docs.npmjs.com/cli/v11/commands/npm-trust
[gh-env]: https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments

### Required secrets (npm)

- No npm token. No workflow reads one.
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

A rollback (a dispatch with `ref`) goes the other way round: `api` first,
`api-repo` last, in the order of the commit the run was started on. If `api`
fails, the run stops before it changes anything else. See
[`runbooks/rollback-hosted.md`](./runbooks/rollback-hosted.md).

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

**Never practise with "Restore to a new project" as it is.** That copy is binary and
takes the scheduled jobs with it: "These jobs start running as soon as the restore
completes" ([Supabase docs](https://supabase.com/docs/guides/platform/clone-project),
read 2027-01-01). Ours send messages and start fixes. Practise with a logical dump
restored into a database that has no way out to the internet.

**Into a new project, from a logical dump (practised on 2027-01-01):**

The whole database came back in 189 seconds on a local machine: 381 tables and
1,310,828 rows, every table with the same row count as the dump. Making the dump
took about 5 minutes. This tests the dump, not the dashboard's own daily backup.

1. Make the four parts one after another. Each run renews the CLI's login, so two at
   once can fail without a message. They hold customer data: keep them off shared
   disks and delete them afterwards.

   ```bash
   supabase db dump --remote --role-only > roles.sql
   supabase db dump --remote > schema.sql
   supabase db dump --remote --schema auth,storage > managed.sql
   supabase db dump --remote --data-only --use-copy > data.sql
   ```

2. **Close the default permissions of the new project before you load anything.** A new
   project gives `anon` and `authenticated` access to everything created in `public`, and
   the dump does not take that back. Without these lines all 294 functions could be called
   by anyone, instead of 27.

   ```sql
   alter default privileges in schema public revoke all on tables from anon, authenticated;
   alter default privileges in schema public revoke all on sequences from anon, authenticated;
   alter default privileges in schema public revoke all on functions from anon, authenticated;
   ```

3. Load `roles.sql`, run `grant mushi_nl_reader to postgres with set true;`, then load
   `schema.sql` and `data.sql`. (That grant was not tried: without it, one line of `schema.sql`
   failed with `must be able to SET ROLE`. Step 4 was not tried either.)
4. From `managed.sql`, take over only our own triggers on `auth.users` and our own policies
   on `storage.objects`. The project already has the tables, and `schema.sql` leaves both out.
5. Refresh the five materialized views. They arrive empty.
6. Put back what no dump contains:
   - the scheduled jobs (87 active that day, all defined in `packages/server/supabase/migrations/`).
     Start them last: they send messages and start fixes;
   - the Vault secrets, so every stored provider key and token has to be entered again;
   - the files in Storage: the dump lists them but does not hold them;
   - the Edge Function secrets, the functions themselves and the Auth settings.
7. Compare before you open it. Counts of tables and rows are not enough: compare the number of
   policies, of tables with row level security, of table grants, and of functions that `anon` may execute
   (`has_function_privilege('anon', oid, 'execute')`).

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
