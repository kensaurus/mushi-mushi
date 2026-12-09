<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# Experience contract (for host apps)

A contract promises what one key user action feels like, and derives what each layer must do to
keep that promise. Write it before building the action, or after Mushi shows two or more `reg`,
`dup` or `dead` reports on the same action. It lives in the app's own repository, at
`experience-contracts/<domain>.<action>.yaml`.

Not to be confused with ADR 0124's *expectation contract*, which says what one fix PR asks of its
reviewer. The `@kensaurus/skills` skill `design-experience-contract` writes these.

## Template

```yaml
contract_version: 1
action: expense.create            # <domain>.<action>
title: Add an expense              # the person's words
intent: "Record what I spent right away so my balance stays right"
journey: daily-logging
user_stage: [novice, expert]
relation: embodiment               # embodiment | hermeneutic | alterity | background

expectation:                       # time (N2)
  ack: { within_ms: 100, form: "button pressed state, row appears at the top" }
  result: "row at the top, month total and balance update at once"
  wait: { budget_p95_ms: 300, beyond_budget: "saved on device; syncing mark until the server confirms" }
continuity:
  preserve: [amount and note being typed, scroll position, selected month]
  on_interrupt: "keep the draft on the device"
  on_session_expiry: "restore the draft after sign-in"

reality:                           # N4
  consistency: "local first, synced in the background"
  read_your_writes: true
  conflict_policy: "keep both versions and let the person choose"
  idempotency: "client-generated UUID as the key"
  displays:                        # every number, status or success word this action changes (N4)
    - shows: "This month's total and the balance on the list header and the home screen"
      source_of_truth: "One function over the rows on the device (synced and unsynced alike), so both screens show the same sum"
    - shows: "The syncing mark on a row"
      source_of_truth: "The row's sync state in the device database, cleared only when the server confirms the UUID"
side_effects: ["budget alert when the remainder drops below the threshold (if enabled)"]

failures:                          # N3
  - case: offline
    user_sees: "Saved on this device. It will sync when you're back online."
    recovery: none_needed          # retry | reauth | edit_input | contact | none_needed
    next_step: "keep going"
  - case: server rejected it
    user_sees: "Couldn't sync this expense: <reason in plain words>"
    recovery: edit_input
    next_step: "tap the row to fix it"
reversibility: { level: 0, undo: "10 s undo, then 30 days in the bin" }
absence:
  not_loaded: skeleton
  empty: "No expenses yet. Add your first one."
  failed: "Couldn't load. Showing what's saved on this device."
  forbidden: "n/a"

language:
  terms: { transaction: "expense", sync_pending: "syncing" }
  units: "yen, no decimals"
  formats: "YYYY/MM/DD, thousands separators"
body: { primary_target_min_pt: 44, one_hand_reachable: true }
habit:
  stable_elements: [add button position, amount field focused first]
  change_policy: "announce in release notes and a first-run hint"
others:
  actor_visible: true
  actor_types: [human, system]
  ai_actions: { explain: "an 'auto' tag on the category; tap for why", undo: "tap to change" }

ending: { feel: "done, and I don't have to remember it" }
values: { stakeholders: [the person, family sharing the budget], at_stake: [accuracy, privacy] }
assumptions:
  user: "records right after paying, one-handed"
  script: "enter the amount; the category can wait"
  excluded: "people using several currencies daily; people entering a week at once"
seams:
  - what: "syncing mark on rows not yet on the server"
    why: "family members can tell it hasn't reached their device yet"
repair: { preferred_path: self_in_place, visibility: acknowledged, notify_reporter: true }

obligations:                       # derived from the lines above; each traces to one
  fe:  ["row within 100 ms", "draft kept on device", "unsynced / failed / conflict shown per row", "10 s undo"]
  api: ["create is idempotent on the client UUID", "errors carry a recovery type"]
  be:  ["detect sync conflicts and keep both versions", "record who created it and how (manual / auto)"]
  db:  ["client UUID primary key", "deleted_at soft delete", "created_by, actor_type, updated_at", "money as integer minor units"]

telemetry: ["tap to row p95 ≤ 100 ms", "sync failure rate, conflicts", "undo rate (high = surprise)"]
amplifies: [speed of recording, confidence offline]
reduces: [instant agreement with the server]
```

## Layer obligations by breakdown

| Code | Frontend | API | Backend | Database |
|---|---|---|---|---|
| `ack` | pressed state within 100 ms; optimistic row | accept long work at once (202) | heavy work in a job | short locks |
| `wait` | progress or skeleton past 1 s; background past 10 s | job status or streaming | a time budget per action | indexes, query plans |
| `con` | state in the URL; drafts autosaved | refresh tokens safely | a drafts endpoint | a drafts table |
| `reg` | invalidate caches after a write | serve the fresh write back | read-your-writes; detect conflicts | replica reads and isolation level |
| `dup` | disable while sending | accept an idempotency key | dedupe retries and webhooks | unique constraints |
| `mis` | show success only after the server confirms; one function per number; "last checked" on outside status | never return 200 with empty values on failure | notice missed outside events | one view per metric |
| `exp` | labels match actions; show side effects first | GET never changes state | list hidden side effects | make cascades and triggers explicit |
| `dead` | a next step for every error | a common error shape with a recovery type | tell temporary from permanent failure | soft delete; constraint errors become meaningful errors |
| `void` | not loaded / empty / failed / forbidden look different | return those four apart | tell "filtered out" from "none" | define what NULL means |
| `lang` | display names apart from schema names; localise | user-facing message keys | a domain glossary | money as integers, times with zones |
| `hab` | keep key elements in place; announce changes | versioning, deprecation periods | announce default changes | announce migrations that change meaning |
| `body` | target size, contrast, focus order, reduced motion | — | — | — |
| `other` | show who changed it and why | return the actor type | log automated actions | `created_by`, `updated_by`, `actor_type`, history |

## Common error shape

```json
{ "error": { "code": "SYNC_VALIDATION_FAILED", "message": "The amount is missing",
  "recovery": "edit_input", "retry_after_s": null, "field": "amount", "trace_id": "abc123" } }
```

| `recovery` | Meaning | Default frontend behaviour |
|---|---|---|
| `retry` | may succeed later | retry button; auto-retry after `retry_after_s` |
| `reauth` | sign in again | resume the original action after sign-in |
| `edit_input` | the input needs fixing | focus the field, say why |
| `contact` | the person can't fix it | a way to get help, with the trace id |
| `none_needed` | nothing to do | explain only |
