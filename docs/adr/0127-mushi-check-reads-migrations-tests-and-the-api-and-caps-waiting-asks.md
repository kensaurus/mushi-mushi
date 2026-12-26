# 0127. Mushi check reads migrations, tests and the API, and Mushi caps the fixes that wait on a person

Status: Accepted (2026-12-06). The owner approved Phase 1 of the determinism research and its
tighten-only defaults on 2026-12-05 (`status/determinism-research.md`, "Phase 1 build list"); the
lead decided the open points on 2026-12-06 under the owner's delegation. Release 8.
Date: 2026-12-06

Extends [0116](0116-mushi-check-on-every-pull-request.md) (three new check items) and
[0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §6 (two new brakes).
Follows [0122](0122-hosted-changes-ship-in-rings-with-a-widget-switch-and-one-step-rollback.md):
every change ships behind a ring-0 release flag. Keeps [0124](0124-promise-measure-adjust-record-decisions-and-show-what-a-fix-asks.md)'s
rule that nothing loosens on its own: everything here only tightens. Keeps
[0095](0095-security-check-for-supabase-apps.md)/[0101](0101-ai-and-agents-scan.md)'s rule format
(TypeScript tables, no YAML), their finding-state words and their "no single score".

## Context

- A migration that drops a policy or takes a permission away can break a live app the moment it
  is applied. On 2026-12-03 a column revoke on one table broke another table's policy. Mushi check
  read screens and copy, not SQL.
- A coding agent can turn a red test green by weakening the test. Nothing stopped a Mushi fix from
  adding `.skip` or deleting a test file.
- An app's CI can already compare OpenAPI specs (mcp-ci `spec-drift`, oasdiff), but Mushi check
  never read the result.
- 1,070 fix PRs in 30 days gave 54 own merges (0124 §Context). Unasked drafts from sources whose
  PRs rarely ship (sentry, library upgrades, AI scans) are asks no one answers.

## Decision

### 1. Migrations item (for every app since 2026-12-24)
`_shared/migration-safety.ts` reads the SQL a pull request **adds** to a migration file. Comments
are stripped, statements are joined across lines, and function bodies and strings are never
read as statements. *Amended 2026-12-25: `DO` blocks and functions the file calls are read, see the end of this section.*
- **Holds** (`HOLD_RULES`): drop a policy, alter a policy, turn row level security off, revoke,
  drop a column, drop a table, add a NOT NULL column with no default, change a column type, and a
  waiver with no reason.
- **Notes**, never a hold: no `lock_timeout` before an `ALTER TABLE` (once per file), and a plain
  `CREATE INDEX` on an existing table. Notes sit in `evidence.notes`, never in `hits`, which GitHub
  and the console list as problems.
- **Exemptions:** a policy dropped and created again under the same name on the same table in one
  file, and a revoke on an object the same file creates (the hardening default). Each has its own
  test.
- **Waiver:** `-- mushi:allow <rule> <reason>` above or on the statement.
- **Measured on Mushi's own 673 migrations (2026-12-05):** as first specified, every rule holding,
  496 files (74%) would have held. With the hold set and the two exemptions, 45 of 673 files
  (6.7%) hold, and 7 of the last 60. The sampled hits are real access changes: revokes on existing
  tables, policy drops with no same-name re-create, and column drops.
- **Amendment 2026-12-25, one reader.** `_shared/sql-reader.ts` splits a file into the statements that
  run when the file does, for this item and for Policies (0122, decision 8).
  - A `DO` block runs at once, so its statements count like any other, after `IF`, in a loop, in an
    exception handler and in the text `EXECUTE` runs.
  - The body of a function is read when the same file makes the function and calls it by name, at the
    call and with the arguments the file writes out. A function the file only makes stays unread. A
    trigger's function counts as called when the file writes to its table further down, an event
    trigger's when the file changes an object after it. A body in another language, or one only the
    run knows, makes the call Not checked.
  - An exemption needs a create that runs whenever the exempted statement does. One in another `IF`
    branch, a query loop or an exception handler does not count, and a dropped policy counts as made
    again only by a create further down.
  - A loop over a list the block writes out gives its names. A name that comes from a query is not
    guessed: a statement that would hold is then **Not checked**, with its line, and the waiver for
    its rule works. A statement built where the block shows none of its text has the rule `built-sql`.
  - A function created again from its own live text (`pg_get_functiondef` with `replace`) is a change
    of that function when every text put in is written in the file. Otherwise the item asks for a
    comparison of the function before and after.
  - A file is "not all read" when its diff is missing or shorter than GitHub's line count, or when a
    string, a comment or a block in it does not close. A changed SQL file is read whole at the head
    commit, up to 20 per pull request. The work per file is bounded.
  - Destructive actions says "not all read" for a code file with no whole diff. It is advisory, as the
    rule itself is.
  - Measured on Mushi's last 50 merged pull requests: 1 reads Not checked where it passed, a revoke in
    a loop over a query. On all 810 migrations: 11 pass to hold, 3 pass to Not checked, 1 hold to pass.
    Reading the functions a file calls changed none of these.

### 2. Tests item (for every app since 2026-12-24)
`_shared/test-weakening.ts`: a deleted test file, an added skip or focus marker, more assertion
lines removed than added across all test files, or a snapshot changed with no source change.
- On a pull request a Mushi fix opened, this holds.
- On a person's pull request it is a note: people delete and skip tests on purpose.
- Measured: 6 of the last 200 master commits would hit. All of them were person release PRs, so
  all would be notes.
- 2026-12-24, before it went to every app: a test file that only moved (GitHub sends no diff and
  `changes: 0`) counts as read. A test file with no diff on a person's pull request is an advisory
  Not checked: a finding there would only be a note, so an unread file must not stop the merge.

### 3. API contract item (flag `pr_check_api_contract`)
*2026-12-24: it stays with the operators (`operator-flags.ts`, ADR 0122) until it has held a break in Mushi
Mushi's own CI (BL-330).*

When an API route or OpenAPI spec changes, Mushi reads the app's `spec_drift` gate run for
**exactly this head** (`gate_runs.commit_sha`). It never uses a run from an older commit of the
same PR.
- Breaking findings: Needs you, each one listed.
- A spec check exists but has no result for this head: an advisory Not checked, which never stops
  a merge.
- No spec check in 30 days: nothing to check. The setup tip appears once, on the project's Mushi
  check setup (`apiSpec`), not on every pull request.
- mcp-ci `spec-drift` now posts the pull request's head sha by default; GitHub's test merge commit
  never matched.

### 4. Per-source draft floor and the ask cap
*Amended 2026-12-24: on for every app, and the flag `ask_cap_and_source_floor` is removed. The cap still
counts asks opened from 2026-12-06. A fix held back is written once on its report
(`custom_metadata.not_drafted`), and the bug says why it has no draft.*

- **Floor.** A source whose 30-day PR-yield lower bound is under 0.15 is diagnosed, not drafted
  unasked: sentry 0.11, skill_run 0.06, library_modernizer 0.02, ai_scan 0.01.
  - The table is keyed by the raw `reports.source`, because the kind "check" spans code_audit
    (0.45) and ai_scan (0.01).
  - Person-reported reports and security sources are exempt.
- **Cap.** At most 2 fixes Mushi started on its own may wait on a person at once, across the
  owner's apps.
  - What counts: open Mushi PRs with no `fix_decisions` row, plus drafts in flight with no PR yet.
    A combined or retried PR counts once.
  - **Only asks opened on or after the flag's start date count (option (c)).** An app is never
    frozen on the backlog it had before the flag: 21 asks were open on 2026-12-05.
  - A third ask is held "ready to draft": dispatch writes no job row, and a lane's own picks wait,
    with the reason in the claim answer. A lane's queue is never held.
  - A person's Fix it always drafts.
  - The count is cached a minute per owner. A fix the cap lets through reserves its place, so the
    count can only be too high.

### 5. Mushi's own MCP is a toxic flow
`mcp_toxic_flow` now recognises Mushi's MCP: the hosted URL, `@mushi-mushi/mcp`, or a server named
`mushi`. It reads strangers' text, reaches private data and has write tools, so it counts as a
trifecta on its own unless its URL carries `?read_only=1`.
- The finding names the mitigations that exist: fencing of reporter text, merges held behind
  checks and a person, and confirmation before write tools.
- The repo's own `.mcp.json` is flagged (tested).
- The hosted MCP keeps no Origin allow-list:
  - it is a remote server and authorises by header, never by cookie;
  - a strict list would break browser-based MCP clients;
  - the reasoning is in `mcp/index.ts`, to be revisited if any route reads a cookie.

### 6. OWASP LLM Top 10, 2026 edition
Rules and probes cite `LLMnn:2026`. Findings stored with a bare 2025 id are read as their 2026 id
(`_shared/ai-scan/owasp.ts`, which is also the published alias):
- 2025 → 2026: 03→04, 04→05, 05→10, 06→03, 07→08, 08→09, 09→07, 10→06.
- 01 and 02 keep their numbers.

### 7. Upload budgets
Release 8 left api with 7.9 KB and api-loop with 4.0 KB of upload headroom. Three route groups moved
to api-more, with api forwarding their paths as for every earlier move:
- local workers (`work.ts`) from api-loop;
- the radar and migration progress from api.
After the move: api 30,640 bytes left, api-loop 275,263, api-more 402,891.

## Rejected
- **Every P2 rule holds:** 74% of migration PRs would hold, including Mushi's own releases.
- **Match a spec result by PR number when the head has none:** it uses a stale head's verdict.
- **Count the whole backlog in the ask cap:** turning the flag on would have stopped all unasked
  drafting on the owner's apps until 21 old PRs were decided.
- **Key the floor by source kind:** one number for "check" would hide code_audit's 0.45.

## Consequences
- Three new item ids in `pr_checks.checks` (`migrations`, `tests`, `api_contract`); a check stores
  up to 12 items.
- Lane claims can answer `claim: null` with the cap's reason and a `readyToDraft` count.
- All four flags are ring 0 and are removed by 2027-01-05. (2026-12-24: the ones for migrations, tests and
  the ask cap are removed and on for every app; the API one stays with the operators, ADR 0122.)
