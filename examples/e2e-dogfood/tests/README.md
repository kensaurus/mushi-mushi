# Full-PDCA dogfood suite

## Against the live console (what CI runs)

**Production guard (`prod-guard.ts`).** `playwright.config.ts` refuses to load,
so no test starts, when any target URL (`SUPABASE_URL`, `VITE_SUPABASE_URL`,
also from `apps/admin/.env`, `MUSHI_API_URL`, `MUSHI_API_ENDPOINT`,
`MUSHI_ADMIN_URL`) is not on this machine, unless both hold:
`E2E_ALLOW_PROD=1`, and the live `GET /health` answers `loadFreeze: false` and
`dbMemory: "ok"`. The load freeze is set and lifted only by the Mushi operator in
Mushi Mushi health > Safety stops, with a reason. An unreachable `/health` refuses. A
live run is then paced by `live-guard.ts`: at most 0.7 backend requests a second
(`E2E_LIVE_RPS` can only go lower), 600 in total (`E2E_LIVE_BUDGET`).

`.github/workflows/nightly-prod-pdca.yml` runs this suite against the live
console, https://mushi.kensaur.us, after each push to master (once that
commit's deploys finish), once a day, and on demand, on `ubuntu-latest`.
Three accounts, three rules:

- **QA account** (`TEST_USER_*`): a member of the owner's team, so it sees the
  real apps. Read-only, enforced: `fixtures.ts` aborts every browser write to
  the backend that a spec did not stub with `page.route`, and fails the test
  when it was a console API or table write (a missing stub, or a confirm
  dialog that stopped asking).
- **e2e writer** (`E2E_WRITER_*`, plus `E2E_WRITER_API_KEY`, its project's SDK
  key): the only account that writes, and only to `writer.ts ›
  WRITER_PROJECT_ID`. Before the first write, `writerSession()` signs it in
  and aborts unless it sees exactly that one project and the SDK key is an
  active key of it. `pipeline-closed-loop` ingests, opens and then closes its
  report (dismissed, false alarm). Unset = the writer specs skip.
- **Outsider** (`TEST_OUTSIDER_*`, optional): an account in its own team.
  `cross-team-isolation` checks, with GETs only, that it can't list, open or
  read another team's app.

The rest:

- specs that need a local stack (`full-pdca`, `user-story-triage`, `teams`,
  the Cursor live tier) skip unless `E2E_ALLOW_WRITES=1`, which `fixtures.ts`
  refuses unless every backend URL is localhost;
- the widget specs need a dogfood app (`MUSHI_DOGFOOD_URL`) and skip without one;
- `admin-visual-regression` is opt-in (`MUSHI_VISUAL_BASELINES=1`): baselines
  can't come from live data in a public repo.

The repo is public, so CI keeps no trace, video or screenshot, uploads no
report, and prints results through `ci-reporter.ts`, which leaves out what the
page showed. Sign-in injects a REST session; no spec types the password.

Run it yourself:

```bash
MUSHI_ADMIN_URL=https://mushi.kensaur.us VITE_SUPABASE_URL=… VITE_SUPABASE_ANON_KEY=… TEST_USER_EMAIL=… TEST_USER_PASSWORD=…   pnpm --filter @mushi-mushi/e2e-dogfood exec playwright test
```

`console-pages.spec.ts` holds the page map: every page and view, and every
retired route with the hub view it now opens. Change it with the console.

## Against a local stack

End-to-end Playwright suite that exercises every stage of the Mushi
Mushi pipeline (Plan → Plan/dedup → Do → Check → Act → Health) against
a real Supabase + Edge Functions stack. Each stage is a separate
`test()`, so the failure line in the report points at the exact rung
that broke.

## Prereqs

Run these in three separate terminals before `pnpm e2e`:

```bash
# 1. Local Supabase (Postgres + Edge Runtime)
cd packages/server && supabase start
pnpm --filter @mushi-mushi/server supabase:serve      # edge functions

# 2. Mushi Mushi admin console
pnpm --filter @mushi-mushi/admin dev

# 3. Dogfood app (glot.it) — or a preview URL via MUSHI_DOGFOOD_URL
cd ../glot.it && pnpm dev
```

### One-time seed for a fresh `supabase start`

The suite POSTs to `POST /v1/reports` with a fixed project/API-key pair
that must exist in the local DB. Seed them once per cold stack:

Pick any local-only value for `MUSHI_API_KEY`, then seed the hash the server
will compare against. The hash is derived from the variable, so the two can
never drift apart:

```bash
export MUSHI_API_KEY=mushi_local_dogfood_dev_only
KEY_HASH=$(printf %s "$MUSHI_API_KEY" | sha256sum | cut -d' ' -f1)

docker exec -i supabase_db_server \
  psql -U postgres -d postgres -v KEY_HASH="$KEY_HASH" <<'SQL'
insert into projects (id, name, slug)
values ('542b34e0-019e-41fe-b900-7b637717bb86', 'glot.it local', 'glotit-local')
on conflict (id) do nothing;

insert into project_api_keys (project_id, key_hash, label, scopes, is_active)
values (
  '542b34e0-019e-41fe-b900-7b637717bb86',
  :'KEY_HASH',
  'glotit-dev', array['report:write']::text[], true
) on conflict do nothing;
SQL
```

`MUSHI_API_KEY` has **no default** in the specs. It used to fall back to a
hard-coded literal documented as a local seed value, but the same string was
also minted as a live cloud key — so running the suite without a local stack
silently wrote reports into the real project. The specs now skip with a clear
message when the variable is unset.

## Environment

| Var                         | Default                                      | Purpose                                                            |
|-----------------------------|----------------------------------------------|--------------------------------------------------------------------|
| `MUSHI_DOGFOOD_URL`         | `http://localhost:3000`                      | Dogfood app under test (only used by tests that drive the widget)  |
| `MUSHI_ADMIN_URL`           | `http://localhost:6464`                      | Admin console URL                                                  |
| `SUPABASE_URL`              | `http://localhost:54321`                     | Local Supabase stack                                               |
| `SUPABASE_SERVICE_ROLE_KEY` | —                                            | Service-role read of `reports` / `fix_attempts` (Plan/Do/Act need) |
| `MUSHI_API_URL`             | `${SUPABASE_URL}/functions/v1/api`           | Override to a deployed API for preview-env testing                 |
| `MUSHI_PROJECT_ID`          | `542b34e0-019e-41fe-b900-7b637717bb86`       | Project to ingest against                                          |
| `MUSHI_API_KEY`             | — (required; suite skips without it)         | API key for `POST /v1/reports`; seed its hash as shown above       |
| `MUSHI_ADMIN_JWT`           | —                                            | JWT for `/v1/admin/*` calls (Do / Check / Health need this)        |
| `MUSHI_E2E_PROJECT_ID`      | the mushi-mushi project                      | Project the console specs open                                      |
| `E2E_ALLOW_WRITES`          | unset (read-only)                            | `1` lets specs write; seeded local stack only (`fixtures.ts`)       |
| `MUSHI_ADMIN_EMAIL`         | falls back to `TEST_USER_EMAIL`              | Login identity for the admin-polish suite (`byok-no-flash`, `dynamic-title`, `favicon-badge`) |
| `MUSHI_ADMIN_PASSWORD`      | falls back to `TEST_USER_PASSWORD`           | Paired password; both vars are consumed by `admin-polish.helpers.ts` |
| `E2E_LIVE_GITHUB`           | unset (no GitHub calls)                       | Set `1` to hit real GitHub in the Act stage                        |
| `E2E_ALLOW_PROD`            | unset (local targets only)                   | `1` allows a non-local target when `/health` says it is safe (`prod-guard.ts`) |
| `E2E_LIVE_RPS` / `E2E_LIVE_BUDGET` | `0.7` (cap) / `600`                   | Pacing of a live run (`live-guard.ts`)                              |

## Run it

```bash
pnpm --filter @mushi-mushi/e2e-dogfood e2e              # headless
pnpm --filter @mushi-mushi/e2e-dogfood test:ui          # Playwright UI
pnpm --filter @mushi-mushi/e2e-dogfood e2e --grep Plan  # single stage
```

> `pnpm --filter … test` is intentionally a no-op (echoes a nudge) — it
> keeps `pnpm -r test` from spawning Playwright browsers in every CI
> matrix cell. The real entry is `pnpm … e2e`.

## What each stage gates on

| Stage       | Needs                                                       | Skip reason if missing                                |
|-------------|-------------------------------------------------------------|-------------------------------------------------------|
| Plan        | Seeded project + API key                                    | — (always runs)                                       |
| Plan/dedup  | `ANTHROPIC_API_KEY` on the functions runtime                | Classifier did not advance past `new` / `submitted`   |
| Do          | `MUSHI_ADMIN_JWT`                                           | Missing admin JWT                                     |
| Check       | `MUSHI_ADMIN_JWT` + judge-batch pipeline                    | Missing admin JWT                                     |
| Act         | `MUSHI_ADMIN_JWT` and a `fix_attempts` row from Do          | Missing admin JWT; a missing Do row fails the step    |
| Health      | `MUSHI_ADMIN_JWT`                                           | Missing admin JWT                                     |

## Admin polish suite

In addition to the core PDCA stages, the suite ships a set of admin-
console polish specs that regression-guard the Wave S / Wave T UX
passes. They all log in via `loginToAdmin()` in
`admin-polish.helpers.ts` (falls back to `TEST_USER_EMAIL` /
`TEST_USER_PASSWORD` when the dedicated `MUSHI_ADMIN_*` vars are unset)
and stub their server payloads so they can run without a live DB.

| Spec                              | What it protects                                                                                     |
|-----------------------------------|------------------------------------------------------------------------------------------------------|
| `byok-no-flash.spec.ts`           | BYOK "Test" button never flashes the table between SWR revalidations                                 |
| `dynamic-title.spec.ts`           | `<title>` re-counts live (pending reports / in-flight fixes) and the freshness pill pulses on load   |
| `favicon-badge.spec.ts`           | Tab favicon shows an unread dot when new reports land while the tab is backgrounded                  |
| `reports-bulk-undo.spec.ts`       | **Wave T.2** — bulk dismiss writes a mutation row and the `Undo` toast round-trips through `/undo`   |
| `confirmation-coverage.spec.ts`   | Destructive actions open a confirm dialog, then the spec cancels. A missing control fails the test. The only skip is missing Supabase credentials (BL-064). |
| `staged-realtime-banner.spec.ts`  | **Wave T.3** — the "N new rows · Apply · Discard" banner renders and announces via `aria-live`       |
| `chart-annotations.spec.ts`       | **Wave T.5** — `<ChartAnnotations>` overlay renders a dot per `chart-events` row and filters by kind |
| `dead-buttons.spec.ts`            | **Wave T** — sweeps 16 Advanced routes for `data-hero-primary` / `data-inbox-primary` / `data-tabbed-sub-nav-tab` CTAs and asserts none land on the 404 fallback |
| `user-story-triage.spec.ts`       | **Wave T** — end-to-end user story: submits via glot.it → opens in admin `/reports` → asserts the `PdcaReceiptStrip` → dispatches → triggers judge-batch → lands on `/repo`. Uses REST-auth + localStorage injection (`injectAdminSession`) to skip the login form, so the spec proves the **real** UI path without owning a login helper |
| `full-pdca.spec.ts`               | Backend **contract** — POSTs directly to `/v1/reports` then inspects DB state via `SUPABASE_SERVICE_ROLE_KEY`. Skipped locally when the service key isn't present (intentional: the key shouldn't live in `.env.local`); hits the hosted project when exported ad-hoc |

## Running the whole suite against a hosted Supabase

Most Wave T specs (`dead-buttons`, `user-story-triage`, the admin-polish
set) only need `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` +
`TEST_USER_EMAIL` / `TEST_USER_PASSWORD`, all of which already live in
`apps/admin/.env` and the root `.env.local`. For an end-to-end sweep
against the hosted project while the dev servers run on `:6464` (admin)
and `:3000` (glot.it):

```bash
# Load env (key = value spacing + CRLF tolerant)
set -a
source <(grep -v '^#' .env              | sed 's/ *= */=/')
source <(grep -v '^#' .env.local        | sed 's/ *= */=/')
source <(grep -v '^#' apps/admin/.env   | sed 's/ *= */=/')
set +a

# Glot.it is served under /glot-it/ in dev, so override the default:
export MUSHI_DOGFOOD_URL="http://localhost:3000/glot-it"
export MUSHI_ADMIN_URL="http://localhost:6464"
export MUSHI_API_URL="$VITE_API_URL"

pnpm --filter @mushi-mushi/e2e-dogfood e2e
```

The counts change with the page map; the nightly log has the latest. Per-run evidence gets written to
`docs/audit-2026-04-23/localhost-playwright-run.md` when run as part of
a PDCA sweep.

## What happens when it fails

Traces, screenshots, and videos are retained under
`playwright-report/` and `test-results/` on failure. Re-run with
`--trace on` locally to capture them on passing runs too.
