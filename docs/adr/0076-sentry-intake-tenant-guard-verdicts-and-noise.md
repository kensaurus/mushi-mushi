# 0076. Sentry intake: only your app's issues, agent verdicts reach Sentry, noise goes to Signals

Status: Accepted (2026-12-01). The owner delegated ADR decisions on 2026-11-30 ("ADRs may be overwritten") and on 2026-12-01 asked to "fix all the plan… reduce the noise… fix the gaps thoroughly… make sure it is robust and applies to general public usage too". It amends [0075](0075-sell-the-diagnosis-three-rings-diagnose-only-by-default.md) §7: Sentry web vitals, a project's noise titles and Sentry issues under its event or user minimum also go to Signals. 0075 carries the amendment note.
Date: 2026-12-01

## Context

These facts were checked on 2026-12-01, against the live database and Sentry.

1. **Issues filed under the wrong app.** A Sentry internal integration posts every Sentry project's issues to its one webhook URL, whatever `?projectId=` that URL names.
   - glot.it's Mushi project had a Sentry webhook secret, so its URL filed two other apps' issues under glot.it, each within seconds of first seen:
     - Sentry issue 7874817615, THE-WANTING-MIND-31 (a RevenueCat error);
     - Sentry issue 7874537456, HELP-HER-TAKE-PHOTO-W.
   - Minutes later the auto-import linked each one to its own app as well.
   - A glot.it fix agent then opened glot.it PR #1654 for the TWM issue.
   - Nothing in `_shared/sentry-ingest.ts` or `api/routes/public.ts` compared the issue's Sentry project with the Mushi project's `sentry_project_slug` or `sentry_extra_project_slugs`.
   - Every write back to Sentry (resolve, archive, reopen, comment) uses an organization-wide token, so it would act on whatever issue a link named.
2. **Agent verdicts never reached Sentry.** Fix attempts that ended without a PR left their Sentry issue unresolved for good:
   - 26 `needs_human`, 4 `not_actionable` and 2 `wrong_repo`;
   - only `already_fixed` resolved the issue, only from a cloud agent, and only when no other attempt was open. Nothing finished it later;
   - `mushi work` and MCP runs (agent `mcp`) only recorded `failure_category`.
3. **Noise.** Many imported Sentry issues are not bugs:
   - rage clicks ("Rage click: 3x on …"), already Signals under 0075 §7;
   - web vitals ("Poor INP: 624.0 on /x", "Poor CLS"), which were filed as bugs, each with a Fix button and a diagnosis;
   - transient network failures (an over-the-air update's "Failed to download from …", "Gateway Timeout").
   - Mushi is public: whatever is decided here applies to every customer's Sentry, not only the owner's ten apps.

## Decision

### 1. Tenant guard on every Sentry intake path

The guard covers the issue, alert and feedback webhook, the Seer webhook, the Seer poll and the auto-import.

- **The issue's Sentry project comes from the payload, with no extra API call.**
  - An issue webhook carries `data.issue.project.slug`.
  - An issue-alert webhook carries the project only as a number. The slug is in its `data.event.url` (`/api/0/projects/<org>/<project>/events/<id>/`).
  - The REST issues API carries `project.slug`.
- **One of the project's own Sentry projects:** accept it.
- **Exactly one other Mushi project lists the slug:** route the issue there, through the same intake. That project must be in the same Mushi organization and the same effective Sentry organization (its own slug, else the organization default). `sentry_project_owners` answers this.
  - The delivery is verified with the receiving project's secret before any routing.
- **No project lists it, or two do:** drop it.
  - Answer 200, so Sentry does not retry.
  - Write an audit row and count it on the receiving project (`sentry_intake_counts`).
- **Fallbacks, so a legitimate one-project setup is never dropped:**
  - A payload that names no Sentry project is accepted.
  - A receiving project with no Sentry project slug configured is accepted too, unless exactly one sibling lists the slug.
  - The docs ask every app that shares an integration to set its slug.
- **A failed owner lookup answers 503.** Sentry then retries, rather than Mushi filing an issue somewhere it may not belong.
- **Links record their Sentry project** (`report_external_issues.sentry_project_slug`). Every write back to Sentry refuses an issue whose project is not the Mushi project's own: the resolve on merge, the archive on close, the reopen, the reconcile and pull, the `Fixes` commit trailer, and the verdict comments and assignments.
  - A link filed before 2026-12-01 is looked up once and its slug stored.
  - **Fail closed.** When the app has Sentry projects configured and an issue's project cannot be confirmed (no stored slug, no token, a failed or empty lookup), nothing is written. The next run asks Sentry again, and the verdict path records a failed `fix_events` row. Only an app with no Sentry project configured keeps writing without the check.
  - A Sentry 404 is not "unknown": the issue is gone. The write answers 404 and the link is stamped closed, so it is not retried forever.
  - **Deploy-order tolerance.** Code that runs before the migration retries without the new columns (Postgres 42703, PostgREST PGRST204): links are kept, signals file as bugs, and reads degrade. The migration still goes first.
  - Dedup and reopen were already scoped by `(project, system, external_id)`. A test now holds that.

### 2. Agent verdicts reach Sentry, from every agent

Cloud agents (`agent-adapters.ts`) and `mushi work` / MCP (`PATCH /v1/admin/fixes/:id`) share `_shared/agent-verdict.ts`.

- MCP's `submit_fix_result` takes `verdict` (`already_fixed`, `wrong_repo`, `not_actionable`, `needs_human`), with the reason in `summary`. Branch and file stats are then not needed.
- The API writes the verdict line itself (`verdict` plus `verdict_reason` on the PATCH), so every client says it the same way.
- The reason is scrubbed of personal data (`pii-scrubber.ts`) before it is posted to Sentry.

| Verdict | Report | Sentry issue | Default |
| --- | --- | --- | --- |
| `already_fixed` | (Superseded 2026-12-02 by [0082](0082-already-fixed-needs-proof.md): only with proof, else parked and the Sentry issue gets a comment.) Resolved, unless another attempt or PR is open. Then it waits, and is resolved when that PR closes without a merge, on either close path (`finalizeFixClosedUnmerged`, the merge queue's own close) | Resolved, with a comment | always |
| `not_actionable` | Unchanged | Archived until escalating, plus a comment with the reason and the report link | archive on, comment on |
| `needs_human` | Unchanged | A comment, plus an assignment when `sentry_assignee` is set | comment on, assignee unset |
| `wrong_repo` | Unchanged | A comment, never archived. If the issue's Sentry project belongs to another Mushi project, the issue is filed there | comment on |

- **Each comment happens once per (project, Sentry issue, verdict), whichever attempt reaches it.**
  - Mushi claims the comment by inserting a `sentry_verdict_notes` row before the call.
  - A failed call deletes the claim, so the next verdict tries again.
  - Every outcome is a `fix_events` row; failures log at error.
- **Why archive by default.** "Nothing in the code explains it" is the case where the issue sits in Sentry's unresolved list forever. Archiving until escalating is reversible: Sentry brings the issue back if it gets worse.
- **Comments are on by default** because they are the only way a Sentry user learns what Mushi decided.
- **Nobody is assigned by default:** Mushi does not know who decides product questions in someone else's team.

### 3. Noise policy as product settings

Rage and dead clicks keep their 0075 §7 behaviour: always signals. The new kinds are filed in the Signals lane by intake, which sets `reports.signal_kind`. `reports.lane` reads that column too, with promotion and a fix already taken still winning.

There is one Signals mechanism, not a second one for Sentry:

- **One lane.** The migration rewrites the lane of `20261130200000_report_signals.sql` with every one of its rules unchanged, plus `signal_kind is not null → signal`. `_shared/report-signal.ts` mirrors it, and `report-signal.test.ts` checks both. A `signal_kind` is why a Sentry issue is a signal. It is not a new source kind: the row is still `source = 'sentry'` in every source filter (`report-source-kind.ts`).
- **One tab.** These rows sit on the Bugs page's Signals tab beside code-audit findings and rage clicks, grouped and dismissed the same way. The row names the setting that filed it, in the Sentry card's words ("Slow-page web vital", "Matched your noise titles", "Under your event or user minimum").
- **One promotion.** A person's "Promote to bug" and intake's promotion at the minimum both run `_shared/signal-promote.ts`: one compare-and-set, and a report that already has its diagnosis keeps it as Classified.

| Kind | Default | Setting |
| --- | --- | --- |
| Web vitals ("Poor INP / LCP / CLS / FCP / TTFB / FID") | **signal (new)** | `sentry_signal_web_vitals` |
| Titles containing the project's text (up to 20, case-insensitive text, never a regular expression) | none | `sentry_signal_title_patterns` |
| Under a minimum of events or users | off | `sentry_min_events`, `sentry_min_users` |

- **Under the minimum, an issue waits in Signals.** It becomes a bug, through the same promotion as a person's (`_shared/signal-promote.ts`), when the auto-import poll shows Sentry's counts reached the minimum. Only the poll re-checks: alerts carry no counts, and issue webhooks fire once, on creation. With the auto-import off, an issue under the minimum stays in Signals and leaves after 14 days unless a person promotes it. A delivery without counts (an issue alert) is filed as before.
- **Two optional filters leave issues out entirely:** a lowest level (`sentry_min_level`) and an environment allowlist (`sentry_environments`). Both are off by default, so no existing customer silently loses errors.
- **A hand import is always filed as asked.**
- **Nothing disappears silently.** Every issue not filed as a bug is counted per day and reason in `sentry_intake_counts`. The Sentry card shows the last 30 days. The reasons are: dropped and routed issues, each signal kind, promotions, level, environment and platform outages.
- **Settings** live on the Sentry card ("What Mushi files from Sentry") and at `GET`/`PUT /v1/admin/projects/:id/sentry/policy`, served by `api-ext` (by `api-loop` until 2026-12-04).

### Defaults, and why

| Setting | Default | Why |
| --- | --- | --- |
| Tenant guard | on, not configurable | A cross-tenant filing is a data leak between apps, not a preference |
| Web vitals as signals | on | Measured slowness has no stack to fix from. It was the largest share of noise the owner reported |
| Title patterns | none | Which errors are noise is app-specific. The transient network failures the owner saw (`Failed to download from`) are offered as examples in the docs, not shipped as defaults |
| Minimum level, environments, event and user minimums | off | Existing customers keep every error they get today |
| Verdict comments | on | The only way a Sentry user learns what Mushi decided |
| Archive on `not_actionable` | on | Reversible (until escalating), and it ends the "unresolved forever" state |
| Assignee | unset | Mushi does not know a team's owner |

## Rejected

- **Pick the newest project, or the receiving project, when two projects claim one slug.** Either choice misfiles silently. Dropping and counting it shows the conflict on the card.
- **Look up the Sentry project of every alert through the API.** The payload already says it, and an extra Sentry call per delivery would eat the organization's rate limit (BL-259 is about exactly that). An API lookup is used only for links filed before 2026-12-01, once each.
- **A level floor of `error` for everyone.** It would silently drop warnings existing customers rely on.
- **Delete or rewrite the misfiled production links in a migration.** The cleanup is an operator action, run after looking at a dry run: the backfill's `unlinkForeign` option (BL-267).
- **Regular-expression noise patterns.** A customer-supplied regex runs on every delivery, which is a ReDoS risk. Plain text covers every case seen.
- **A new `reports.source` value for Sentry signals.** Every Sentry path (resolve-back, reconcile, links, badges) keys on `source = 'sentry'`.

## Consequences

- Migration `20261201160000_sentry_tenant_guard_verdicts_noise.sql` must be applied before `api`, `api-ext`, `api-loop`, `sentry-seer-poll` and the agent pollers deploy. The new code selects and writes its columns.
- `reports.lane` is recomputed once (`ALTER COLUMN … SET EXPRESSION`, Postgres 17). The migration is dated after the other 2026-12-01 migrations (`20261201100000`, `20261201120000_site_check_tick`, `20261201140000`), none of which changes the lane.
- Rows filed before the change keep their lane. Their web vitals stay bugs until they are closed.
- A promoted signal spends a diagnosis, as a person's promotion does.
- The two glot.it links misfiled on 2026-12-01 still exist; their reports are dismissed. No write back to Sentry uses them, and the backfill's `unlinkForeign` removes them (BL-267).
- **Verdicts recorded before this change** are applied once by an operator, after deploy: `POST /v1/admin/sentry/verdict-backfill` (super admin, dry run unless `dryRun: false`; `_shared/sentry-verdict-backfill.ts`).
  - It takes open reports only; closed ones are skipped.
  - It acts only when a report's latest attempt is the verdict.
  - It is idempotent through `sentry_verdict_notes`.
- **Every customer gets verdict comments and `not_actionable` archiving on by default.** Both are turned off on the Sentry card (What Mushi files from Sentry → When a fix agent opens no pull request) or with `PUT /v1/admin/projects/:id/sentry/policy`.

## Amendment (2026-12-17): a wrong repository is a routing mistake, not a verdict on the bug

On 2026-12-16 five verified backend bugs were sent to their app's frontend repository. The agent said
the code was in another repository, and that answer closed the reports.

- **Choosing.** A dispatch that names no repository goes to the linked one its report points to
  (`_shared/repo-target.ts`): the one the component names, else the only one the report names, else the
  one whose folders alone hold its files. Otherwise the primary one, as before. It is kept on the job
  as `routed_repo_id`, so the job still meets every automatic gate.
- **Answered "another repository".** The same job goes once to an untried linked repository, with the
  same instructions and payer. After that, or when none is left, the report goes back in line with the
  reason. This answer never closes a report; `not_actionable` still does, on the operators' apps
  only (`verdict_auto_close`, ADR 0122), and since 2026-12-24 only when the answer gives evidence: "I
  changed nothing" alone leaves the report open with that note.
- **A local worker's answer** starts no cloud agent: the report goes back in line and names the
  repository to try.
