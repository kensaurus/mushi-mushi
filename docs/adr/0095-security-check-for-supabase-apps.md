# 0095. A security check for Supabase apps: prove it's open, fix it, prove it's closed

Status: Accepted (2026-12-02). The owner approved Mushi becoming a security
checker for vibe-coded apps, Supabase first ("please proceed ... complete
everything thoroughly ... test on our own projects thoroughly"), through the
team lead of the 2026-12-02 security release.
Date: 2026-12-02

Supersedes:

- ADR [0038](0038-known-vulnerability-findings-are-bugs.md) decision 1, the
  part that says "security scanner" never becomes the category word and that
  there is no top-level Security page. Known holes in dependencies stay as 0038
  decided (bugs in the normal queue, the card on Full-stack audit).
- ADR [0074](0074-security-proof-release-kits-and-store-media.md) decision 1,
  the part that says Mushi never runs a scanner. Mushi now runs its own
  security check. The rest of that sentence stands: Mushi never bundles or
  hosts Semgrep registry rules or opengrep rules, and the host's CI still runs
  OSV-Scanner, Gitleaks, ZAP and Nuclei.

Amends ADR [0069](0069-builder-console-is-the-fix-loop.md): the builder
sidebar becomes Home, Bugs, Screens, Fixes, **Security**, Connect, Settings.

## Context

Apps built with AI coding tools on Supabase ship with their data open. The
public key is in every copy of the app; row level security decides what it can
read. CVE-2025-48757 (Lovable, 2025) was exactly this: tables with row level
security off or with `USING (true)` policies, readable by anyone with the
public key. Escape's study of about 5,600 vibe-coded apps found the same
pattern at scale, plus secret keys shipped in client bundles. Supabase is
replacing `service_role` with `sb_secret_` keys (early 2027); both skip row
level security and both end up in bundles.

Mushi already held most of the parts: the Supabase connector's read-only
snapshot, the radar's Supabase detectors, the advisor card on database health,
one secret-pattern list shared by the server and the CLI, vuln-watch's run
lease, the native config check's way of turning a deterministic check into
reports (ADR 0086), JSON rule packs with per-app overrides (design.rules), and
ADR 0082's rule that "fixed" needs proof.

A founder does not want another dashboard of warnings. They want three
answers: is it open, fix it, and is it closed now.

## Decision

1. **The wedge is narrow: prove it's open, fix it, prove it's closed.**
   Supabase first. One page, **Security**, in the builder sidebar. One status
   line, one main action (**Scan now**).
2. **Proof of ownership before any live test.** A live test runs only against
   `https://<ref>.supabase.co` for the project the app connected with its own
   Supabase access token. Never against a URL a caller typed. No connection, no
   check.
3. **Read-only, always.** The catalog is read through the hosted Supabase MCP
   with `read_only=true` (relations and grants, policies, buckets, storage
   policies, the security advisor). Live tests only read, list or sign in:
   - anon read: one row with only the public key; kept: status, count, column
     names, SHA-256 of the response; never row values;
   - anon list: one file name of a public bucket; kept: the count;
   - opt-in two-account read: the customer saves two test logins (Vault refs
     only); account A asks for account B's rows by B's id; kept: counts;
   - the live site's own scripts, for a `service_role` JWT or `sb_secret_` key
     (the role is decoded by `jwtRole` in both secret-pattern twins); kept:
     path, line, a fingerprint.
   Mushi never tests a write. A finding that needs a write to prove stays High.
4. **Critical only with probe evidence.** `decideSeverity` is the one place
   severity is decided: a finding from settings alone is at most High, whatever
   the rule pack or an override says. Critical needs the rule's own live test
   to have reproduced it: a reproduced finding goes up one step (capped by the
   rule's proven severity), so a public table with only a user column read
   live is High, and personal data or row level security off read live is
   Critical. No model judges severity.
5. **Our own rules only.** `_shared/security-check/security-rules.json`: each
   rule is a check, a severity, a proven severity, a plain-words why, a fix and
   how the re-test closes it. No Semgrep registry rules, no CodeQL, no hosted
   third-party pack. Supabase's own advisor lints are filed as findings (not
   only a card); a lint about a table Mushi's rule already flagged joins that
   finding, so there is one report per table.
6. **Findings are reports.** Source `security_check`, one open report per rule
   and target (`pattern_key`), `classified`, so the normal fix pipeline takes
   them. Each report carries a proposed migration. For a table with an owner
   column the migration turns row level security on and adds owner policies in
   the same file. For a table with no owner column it does not guess: turning
   row level security on without a policy turns the app off, so a person writes
   it.
7. **Closed means proven.** A report closes (`verified`,
   `custom_metadata.resolution.kind = 'security_recheck'`, with what proved it)
   only when the check that found it ran again and it no longer reproduces: a
   live test reads no rows, or the settings no longer show it. A merged fix
   re-tests at once and daily; while the live project still shows the problem
   the report stays "Merged, not live yet: apply the migration". An agent's
   "already fixed" never closes a security finding (ADR 0082's commit proof
   does not apply to this source). A proven-closed finding that comes back
   reopens.
8. **"Secure" is never said.** An empty result reads "Nothing found in the
   checks that ran" and lists every check that did not run, with why.
9. **Overrides are a person's, visible and audited.** Per app, in a console
   session only (`jwtAuth`): turn a rule off, lower a severity (never to or
   from Critical), accept a target as meant to be public. Each change is in the
   audit log and on the page. A rule turned off stops new reports and never
   closes one.
10. **Scan now** takes the app's lease (`security_check_claim`, the
    vuln-watch pattern), 6 runs an app an hour. MCP: `run_security_check`
    (write), `list_security_findings` (read, untrusted-wrapped),
    `verify_fix` (write).

## Rejected

- **Running Semgrep or CodeQL with registry rules.** Their licences forbid
  offering those rules as a service, and the hole this wedge closes is in the
  database settings, not the code.
- **Letting an AI decide severity or closure.** A model can be wrong in a
  confident voice; a probe cannot.
- **Write probes** (insert a row to prove an open write policy). They change
  the customer's live data.
- **A score or grade.** A grade says "secure" by another name.
- **Filing per app when several apps share one Supabase project.** For now
  each app runs its own check, so a shared project's findings are filed in
  each app. Folding them per database is a follow-up.

## Consequences

- Mushi now runs a security check and has a Security page; positioning work
  may use "security check" as a category word for this wedge.
- A new edge function, `security-check`, and migration `20261202250000`
  (reports source, open-report index, lease, runs, settings, daily re-test).
- The scoped Supabase token may not read the publishable key; the page then
  asks for it and refuses a secret key.
- Rollback: unschedule `mushi-security-check`, remove the nav entry; the
  reports stay in the normal queue.

## Amendment 2026-12-04: decide many findings at once, fix later, fix all

- **One request per choice.** `POST /v1/admin/projects/:id/security-check/decide`
  (`jwtAuth`, viewers refused, audited) takes `accept`, `later` or `reopen` for
  1 to 100 findings with one reason. The app's overrides and each finding's
  report change in the same request. If saving the overrides fails, no report
  moves. Each finding gets its own result: done, or skipped and why. Like
  turning a rule off, only a person in a console session can do this.
- **Fix later.** A real finding can wait until a day (at most a year ahead,
  stored in the report's `custom_metadata.security_check.later`). It is not a
  closed status: the report stays open, the page lists it under "Set for
  later", and the status line never says "nothing found" while one waits. On
  its day it is open again with no job needed. Automatic fixes (fix-worker's
  automatic gate, spend-down) skip it until then. A person can still fix it.
- **Reopen** undoes an acceptance (the override and the report) or brings a
  later finding back now.
- **Fix all** starts one fix per open finding whose draft changes something.
  A draft that is only commented-out advice needs a person's choice first.
- Every action ends on a result panel: what started, was accepted, failed or
  was skipped and why, plus what the last scan did not check.

## Amendment 2026-12-04: made outside your migrations

- **Why.** A policy made in the dashboard was live in our own project with no
  migration behind it. Nothing showed it: the catalog rules judge what a
  policy allows, not where it came from.
- **What.** A new rule, `live_only`, and a check, `drift`. The run reads the SQL
  migrations of the app's connected GitHub repo (default branch, one pinned
  commit, through `recipe-github.ts`, the same GitHub App reader the recipe and
  the AI scan use) and lists live row level security policies (public and
  storage) and public security definer functions that no file creates.
  Extension-owned functions and event trigger functions are left out (an event
  trigger function can not be called through the API, and Supabase's docs give
  `rls_auto_enable()` as a snippet to paste). Rule pack version 2.
- **One finding** (`drift:objects`) for every live-only policy and definer function, so one Fix it
  opens one pull request with one migration for all of them (the fix pipeline makes one PR per report).
- **Draft.** One block per object, marked `-- object: <name> | keep|remove`.
  Kept (the default): real SQL that writes it down as it is live (a function's
  own EXECUTE grants included), so Fix it adds it to the repo without changing
  anything live. Removed: its `drop` line. The other choice's lines stay in the
  block behind a fixed comment prefix, so a choice flips back without the live
  definitions.
- **Keep or remove is a person's call.** On the Security page a person ticks
  the objects to remove; `decide` (action `remove`) checks each is named by the
  latest finished scan and is in the draft, refuses while a fix runs or a scan
  holds the app, needs a reason, and writes one audit row per object (keep or remove). The choice is stored on the
  report (`custom_metadata.security_check.remove`), so every later scan redraws
  the draft from the live catalog with it. The report text the fix reads carries only each object's
  chosen lines (it is capped at 8000 characters); the full draft stays in the report's environment. The scan marks these reports
  `person_only`: the automatic fix gate and spend-down never start them, and
  Fix all skips them.
- **Never a pass.** No connected repo, no SQL files found, a truncated tree, more
  than 3,000 files or 16 MB, or any file not read: "not checked" with the reason,
  and no open drift finding is closed by that run.
- **Not compared: grants.** Supabase's default privileges make every live grant
  look intended.
- Accepting a drift finding names its objects (`only`), like an advisor lint.

## Amendment 2026-12-05 (ai-sec): drift on a database other apps share

Hotfix #1387 made the drift list read-only whenever another app is connected to the same Supabase
project. Release 4 sorts the live-only objects by owner instead (`_shared/security-check/drift-owner.ts`),
failing closed:

- **excluded:** another app on the project creates it in its migrations. It is that app's and is left
  out of this app's finding (counted only).
- **owned:** every other app's migrations were read (apps in another workspace are never read and count as
  unreadable), none creates it, and its name (a function's, or a policy's table) starts with this app's
  own prefix (the `word_` or `word_word_` most of its declared names carry: at least 3 names, 60%) and with
  no other app's. Only owned objects get a block in the draft, so only they can be kept or removed.
- **unclaimed:** everything else, including objects of tools that are not Mushi apps. Listed on the finding
  (`facts.unclaimed`), never in the draft: no drop line and no write-down line, because a written-down
  object would make this repo claim another app's object on the next scan.

`decide` refuses to remove an object that is not in the report's `facts.owned` on a shared database (a
draft from before release 4 has none, so nothing on it can be removed). A saved removal is shown on the
page in one line, and no removal box ever starts ticked.

A saved removal plan needs a person's confirmation on the Security page after hotfix #1387 (before it,
saved removals rendered already ticked). `decide` (console only) now stores
`custom_metadata.security_check.remove.confirmed: true`. A plan without it is not applied by the next
scan, and every path that starts a fix refuses the report with "Confirm these removals on the Security
page first" (`_shared/security-check/drift-confirm.ts`): `POST /v1/admin/fixes/dispatch` (the report
page, the API, and an MCP key's approval, which runs the same checks), `dispatchFixForReport` (Slack,
Linear, voice, pipelines, design actions), fix together (skip code `confirm_first`), a lane's queue
(`PUT …/queue`, `enqueueReports`), and the worker claim, which passes over such a report.

### Amendment 2026-12-07: one place per object

*2026-12-24: on for every app. The flag `drift_attribution_v2` and the first version are removed. Another
app is always one of the same workspace: an app of another workspace on the same project is never read or
named, and leaves every object it could own unclaimed. A report closed as moved names the finding its
objects are on now.*

On the first shared project measured (four Mushi apps), every app listed the same 329 to 334
"unclaimed" objects, and 5 of them were another connected app's: only this app's own prefix could
claim an object, so a sibling's prefix or a table a sibling creates never counted. Now
(`attributeDrift`) each live-only object gets one place, in this order, failing closed as before:

1. an app's migrations declare it: that app's;
2. a policy on a public table exactly one connected app's migrations create (`Declared.tables`): that app's;
3. its name starts with exactly one app's prefix (a function's name, a policy's table, or for a policy on
   `storage.objects` the policy's own name, because every app's storage policies share that table);
4. otherwise **outside**: no connected app made it.

Two matching apps, or a sibling repo that could not be read, leave the object unclaimed (listed read-only)
and never make it this app's or outside. Another app's objects are only counted on this app's finding
(`facts.otherApps`). Outside objects are one read-only finding, `drift:outside` ("Policies and functions
no connected app made", severity low, grouped by name prefix), on the **holder**: the earliest-created
Mushi app in the same workspace connected to that project; the finding says so. Every other app's own
finding names where they are. An explicit holder choice waits until someone asks for it.

A drift report that vanishes because its objects now show elsewhere is not a fix: when objects it listed
still exist live, the scan closes it as `dismissed` with `closed_reason = 'moved_to_other_app'` (migration
20261211100000; silent, set only by the scan) and `custom_metadata.resolution.kind = 'drift_moved'`, and
lists it in the run's `moved`, not `closed`. It stays open when an app of another workspace joined the
database and nobody can say any more whose the objects are (2026-12-24). A report whose objects are really gone still closes as verified.

## Amendment 2026-12-05: the drift fix is Mushi's draft, not a model's

- **Why.** The first live Fix it on a drift finding (13 removed, 1 kept) went to the
  fix model, which answered "needs a person": its code view had no migrations
  folder, and nothing outside the report's untrusted fence said a person had
  already chosen. The Security page then showed the finding as plain "Open".
- **What.** For a `live_only` report fixed alone, the fix worker skips the agent
  hand-off, the code context floor and the model (`drift-fix.ts`): the fix is
  `compactDriftDraft` of the stored draft, byte for byte, as one new file
  `<version>_record_live_objects.sql` in the folder with the most versioned
  migrations (`supabase/migrations` first on a tie), and in every folder that
  holds at least 90% of the same file names (a mirror, such as a Helm copy).
  The version is the time now in the folder's width when later than the newest,
  else the newest plus one. The PR then runs the usual guards, quality gate and
  review. The PR title carries a short id of the draft; a new try with the same
  draft after its PR was closed stops with the reason instead of reopening it.
- **Security page.** An open finding whose latest fix attempt stopped without a
  pull request shows "The last fix stopped:", the reason, and a link to the attempt.
- **Kept functions keep their grants.** The SQL runner can return the EXECUTE
  grantee array in its text form (`{postgres,service_role}`); the draft read it as
  a string and granted to `"{"`, `p`, `o`, ... (seen live). `roleList` reads both forms.
- **The PR opens green (2026-12-05, owner via lead).** A new migration changes the
  migration count that READMEs state and checks like docs-stats compare. Mushi's own
  repo states it in 24 READMEs. The fix reads the tracked READMEs (at most 100) at
  the base commit and bumps each line that states the current number of SQL files in
  the target migrations folder ("652 SQL migrations", "| SQL migrations | 652 |") by
  one, as whole-line find/replace edits. A line with another number, or a line that
  repeats in its file, is left alone and listed under "Not updated" in the PR body.
  CI repair (ADR 0032) is not the fallback: it runs only on cloud-agent PRs.
- **Honest state.** The Fix it confirm says a new migration can break checks that
  count files, what Mushi updates, and that Mushi merges nothing until checks pass
  (every service merge needs CI passed on the head, gated-merge.ts). While the fix's
  open PR has failing checks the finding says "Checks failing on PR #N: <check
  names>", from `ci_jobs` on that PR's head.
- **Shared database: no migration.** Behind the Security page's read-only list for a
  Supabase database another app also uses (ai-sec's hotfix), the fix worker refuses a
  drift migration itself when the app's `supabase_project_ref` is used by another app
  (a read error counts as shared), so a draft with removals saved before that hotfix
  can never drop another app's objects (`driftSharedDbRefusal`).
- **Order of the worker's drift guards:** an unconfirmed removal plan
  (`custom_metadata.security_check.remove` without `confirmed: true`, the same rule as
  ai-sec's `drift-confirm.ts`), then a shared database, then removals of objects not in
  `facts.owned`, then the same draft after a closed PR. Each stops the attempt with its reason
  before any repo read or write.

## Amendment 2026-12-16: the tenancy check

- **Why.** The owner's multi-tenant isolation rules (shared tables with a tenant column, RLS on the
  tenant, `app_metadata` never `user_metadata`, keys and indexes on the tenant, an FK to the tenant for
  offboarding, no role that skips RLS). Sources: the AWS SaaS tenant isolation whitepaper, the
  PostgreSQL RLS docs (owner bypass, FORCE, BYPASSRLS), Supabase's RLS guide and Azure's multitenancy
  checklist. Layer 1 is catalog rules here; the code side (tenant from the token, scoped queries, cache
  and file prefixes, jobs) is a read-only audit skill, layer 2.
- **What.** `_shared/security-check/tenancy.ts`, one read-only catalog query (`SQL_TENANCY_CATALOG`, only
  tables with a tenant-looking column and the tables they point at) and nine rules, `tenant_*`, rule pack
  version 3, check id `tenancy`. Severity as for every catalog rule: at most High, no probe.
- **The model is a person's choice.** The tenant column is detected (the tenant-looking column the most
  tables point at one table with, at least 3; a tie is no model) and shown on the Security page with
  Confirm and No tenants. It is stored in `security_check_settings.overrides.tenancy` (console session
  only, audited; `parseOverrides` keeps it for every writer). **Tenancy findings are filed only on a
  confirmed model**: on a detected one they are listed as `proposed`. That is how the check reaches the
  apps one at a time: each app is checked by hand before a person confirms it.
- **Fail toward no finding.** What the catalog cannot judge is shown as a fact, never filed: a policy
  calling the app's own function, a service-role-only or `app_metadata`-role policy, a public slice, a
  trigger that sets the tenant column, audit and archive tables, rows deleted with a parent row, rows
  kept when the tenant is deleted (some apps must keep records). The pilot (2026-12-16, three apps' live
  catalogs, read-only) found each of these as a false positive first.
- **Shared database.** Only the tables the app's own migrations create are judged; without that list
  (no readable repo) there is no model.
- **Grouped.** A rule that names many tables is one finding (`tenancy:<rule>`) with its targets, accepted
  like an advisor lint (`only`).
- **Person only.** A tenancy fix changes who reaches which tenant's data, so the automatic gate and
  spend-down never start one (`person_only`, `person_why: 'tenancy'`); the index finding is the exception.
- **Closing.** A tenancy finding closes only when the same model, read again, no longer shows it. A
  changed model or "no tenants" closes nothing.
- **Left to Supabase's advisor:** a security definer function's `search_path` and who may execute it
  (`function_search_path_mutable`, `*_security_definer_function_executable`), so one problem is one report.

## Amendment 2026-12-17: re-test once the fix is live

- **When.** A fix merged for a finding is re-tested at the merge (`fix_merged`), which often runs before
  the deploy applies its migration. fix-verifier now asks for one more re-test when the fix is first
  seen live (`fix_live`, once per fix, when `fix_attempts.live_at` is set).
- **Scope.** That run reads the app as any run does but judges and probes only that report's finding,
  and writes only through a handle that can update that one report. Still found, it reads "merged,
  still open"; gone, it closes as proven by the same step a full run uses. It never files, reopens or
  dismisses a report, and its run is never "the latest scan": the Security page, the PR check and the
  decide step skip `fix_live` runs. It runs under the app's run lease.
- **Composite tenant keys.** `tenant_fk_cross` no longer counts an old single-column key when another
  key on the same table covers it: same parent columns, its tenant column pointing at the parent's own
  tenant column, validated (not NOT VALID), and MATCH FULL or no other column of the key that can be
  NULL while the reference is set. NOT NULL says that, and so does a validated
  `CHECK (ref IS NULL OR company_id IS NOT NULL)` of exactly that shape; no other expression counts.
  With two tenant levels (projects under organizations) the key must carry the narrower one.
  MATCH SIMPLE on a nullable tenant column alone is no cover: a row with the tenant NULL skips the check
  (a fix on 2026-12-17 left 34 such rows). A catalog read without these facts never counts as covered.
