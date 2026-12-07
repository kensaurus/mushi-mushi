# 0109. A worker routes each new run to the Cursor account that still has credit

Status: Accepted 2026-12-04 by the team lead (Claude) under the owner's delegation
("if it reaches 100% … auto route to other cursor account intelligently … keep the
system robust and smart"). Amends ADR [0048](0048-local-workers.md) (one Cursor
account per machine).
Date: 2026-12-04
Related: ADR [0023](0023-ai-keys-can-be-shared-by-every-app-in-an-organization.md) and
[0031](0031-universal-ai-keys-serve-every-app-their-owner-owns.md) (the cloud key order,
unchanged), [0028](0028-spend-down-expiring-agent-credits.md) (spending expiring credit),
[0087](0087-local-coding-agents-run-in-a-sandbox.md) (what a run may see),
[0090](0090-tamper-evident-audit-trail.md) (audit row first),
[0092](0092-automatic-safety-stops.md) (stops and kill switches).
Code: `packages/cli/src/worker/cursor-accounts.ts`, `worker/daemon.ts`, `worker/sandbox.ts`
(`forCursorKey`), `worker/protocol.ts`; server `_shared/work-lanes.ts`
(`parseAccountRoutingInput`, `accountRoutingFrom`, backoff), `_shared/work-telemetry.ts`
(`cleanAccounts`), `api/routes/work-heartbeat.ts`, `api/routes/work-status.ts`
(`PUT /v1/admin/work/hosts/:id/accounts`), `api/routes/work.ts`; migration
`20261204620000_worker_account_routing.sql`; console
`apps/admin/src/components/pipeline/WhoPaysSection.tsx`, `lib/whoPays.ts`. Cloud keys and
spend-down: `_shared/cursor-usage.ts`, `_shared/cursor-usage-db.ts`, `_shared/cursor-keys.ts`
(`cursorKeyForNewWork`), `_shared/agent-adapters.ts` (`markCursorKeyExhausted`),
`_shared/spend-down.ts` (`spendDownWindow`), `spend-down-worker/index.ts`,
`api/routes/byok-usage-meter.ts` (`PUT /v1/admin/byok/keys/:keyId/usage-meter`, in api-more),
`api/routes/settings-research.ts` (the key list), console
`components/settings/CursorUsageLine.tsx`.
Tests: `cursor-accounts.test.ts`, `daemon.test.ts`, `protocol.test.ts`, `sandbox.test.ts`
(CLI); `work-lanes.test.ts`, `work-status-routes.test.ts`, `audit-required-sites.test.ts`,
`cursor-usage.test.ts` (incl. parity with the CLI router), `agent-adapters.test.ts`,
`spend-down.test.ts` (server); `whoPays.test.ts`, `WorkersPanel.test.tsx`,
`CursorUsageLine.test.ts` (console).
Research: `cursor-routing-2026-12-04.md` (operator notes, not in the repo).

## Context

ADR 0048 gave each machine one Cursor identity: a browser sign-in in the sandbox,
or `CURSOR_API_KEY`. "Switch account" changes it, but it waits for every run in
flight (up to 30 minutes), signs out and needs a person to approve the sign-in
on cursor.com.

When the account ran out of included usage, every lane on the machine waited 30
minutes. The server's lane backoff and its report-loop guard counted each
refusal as a machine failure. On 2026-12-03 an operator paced two pools of one
account by hand. A second account sat unused until someone switched by hand.

Cursor's legacy plans have two monthly pools: first-party models (Grok, Composer)
and Other Models. Unused usage does not roll over. When on-demand billing is on,
the plan keeps going at API prices. When it is off, requests stop
(cursor.com/help/models-and-usage/usage-limits, 2026-11-23).

Cursor documents no headless usage call. The CLI's `/usage` is interactive. The
Admin API is for teams only. The dashboard's own call
(`DashboardService/GetCurrentPeriodUsage`, after `auth/exchange_user_api_key`)
answers on a user API key. Its shape is documented by several open-source readers,
and it matched the dashboard within a point on 2026-12-03.

## Decision

1. **One key per account, chosen per run.**
   - worker.json `cursorAccounts` lists each account as `{ id, keyEnv, email?, meter? }`.
   - `keyEnv` names the environment variable that holds the user API key. The key
     never goes in the file and never leaves the machine.
   - A run gets only its account's key, as `CURSOR_API_KEY`, through the sandbox's
     `forCursorKey` view.
   - Repo code gets no Cursor key. `NEVER_PASS` covers `CURSOR_API_KEY_*`.
   - A machine with `cursorAccounts` has no logout or login switch.
   - `cursorAccount` (one sign-in) and `cursorAccounts` cannot be set together.

2. **The policy is on the server; the choice is on the machine.**
   - The owner's order, caps, stops and "use accounts without a meter" are stored in
     `work_hosts.account_routing`.
   - They reach the machine in the heartbeat answer (`accountRouting`), parsed by a
     closed parser.
   - The machine applies them when it claims, so only new runs move. A run in flight
     finishes on its own account.

3. **Routing rules (cursor-accounts.ts R1–R9, one test each).**
   - R1. An account is skipped when it is stopped, its key is missing, it is spent,
     it is signed out or it is cooling down.
   - R2. The run's pool comes from the account's own first-party model list.
   - R3. A full first-party pool spills into Other.
   - R4. With on-demand on, the cap drops by a margin, and any rise in on-demand
     spend stops the account until its reset.
   - R5. Unknown usage is never headroom. Such an account runs only as the machine's
     only account, or when the owner allows it.
   - R6. Order: by default every account has the same place, so the earliest reset
     goes first, then the most room. An order the owner sets comes before both.
   - R7. Refusals:
     - usage: spent until a reading shows room again or the cycle ends;
     - sign-in: off until a reading proves the key;
     - rate limit: a short cool-down;
     - a refusal whose words were cut off counts as usage.
   - R8. Only new runs are routed.
   - R9. When nothing can take a run, the lane takes no claim, its state is
     `account-wait`, and the machine says why and when the next account frees up.

4. **A spent account's refusal is not the report's.**
   - The claim records `cursor_account_id` and `account_spent`.
   - The report goes back to the front every time. The once-a-week requeue limit is
     for the report's own failures.
   - `laneInfraBackoff` and `infraLoopingReports` neither count such runs nor let
     them break a streak.
   - The daemon does not raise the lane's machine-failure streak, and other lanes do
     not wait.

5. **Who pays, in the console.** The machine's card on Pipeline > Workers shows:
   - one sentence: who pays now and who is next;
   - one row per account: its meters, its reset date, its on-demand state and its
     state.

   The owner can do the following from a console session only:
   - reorder the accounts;
   - set where each one stops (50–100%);
   - stop one account, or all of them;
   - allow accounts whose usage cannot be read.

   `PUT /v1/admin/work/hosts/:id/accounts` writes its audit row
   (`worker.account_routing_change`, with before, after, the stopped ids and an
   optional reason) before the change, per ADR 0090. It refuses ids the machine did
   not report.

6. **What is sent.**
   - The heartbeat sends only each account's id, its masked e-mail, its percents,
     its reset date, its on-demand state and spend, its plan name, the age of the
     reading, a read-error word and its running count.
   - The server cleans each field (`cleanAccounts`).
   - The meter call sends the key only to Cursor, from the worker process.
     The meter is off unless an account sets `"meter": true` (ADR 0109
     decision, 2026-12-04: Mushi never reads an account through an
     undocumented call without being asked).

7. **The same rules for the keys in Settings > AI keys** (cloud agents and
   spend-down use the same Cursor accounts).
   - A key's usage meter is OFF by default (`usage_meter`). Its owner turns it on
     in Settings > AI keys with a reason, written to the audit row
     (`byok.usage_settings_changed`) before the change. The lead's decision
     (2026-12-04): reading a customer's account through an undocumented call
     without asking is a trust problem.
   - Every spend-down tick (pg_cron, every 10 minutes) reads the meter of each
     active Cursor key that has it on, at most every 10 minutes per key, and
     stores it in `byok_keys.usage_reading`. It never stores the key or the
     token. Each read gives up after 8 s, and the whole pass after 25 s.
   - A key whose on-demand spend rose since its last reading in the same cycle
     gets `exhausted_until` = its reset. It is billing past its plan.
   - A new cloud agent (`cursorKeyForNewWork`) tries the pool in this order:
     - the owner's place first: the app's own keys, then its organization's,
       then universal keys (ADR 0023/0031), then each key's priority;
     - at the same place, the account that resets first, then the most room;
     - keys with no fresh reading after every key with room, in the owner's
       order (as before this ADR).
   - A key whose account is at its cap is set aside. It is never the last
     resort either. Each key has its own caps per pool (`usage_cap_first`,
     `usage_cap_other`; 50..100, default 98, a point lower with on-demand on),
     set in Settings > AI keys and audited.
   - The app's Integrations key (no pool row) stays first, as before.
   - A key Cursor refuses as spent rests until its account's reset when no
     renewal date was typed in.
   - Spend-down's window still runs to the date the owner typed (the console
     requires it to turn spend-down on).
   - Each tick paces the account:
     - it dispatches nothing at the cap;
     - it waits when the account uses its plan faster than 1.5× the straight
       line to its cap by its reset;
     - with no reading, the daily count limit applies, as before.
     The summary says why (`pace`).
   - Settings > AI keys shows each Cursor key's meter, its reset, its caps and
     what happens at the cap. Off, it says "Usage meter: off. Turn it on to
     route new fixes by the credit this account has left.

## Consequences

- **Deploy order.** Apply the migration before the functions. Until it is applied:
  - the functions read the new columns with a fallback;
  - the PUT answers 409 `MIGRATION_PENDING`;
  - claims end as before, without the account.
- **Old daemons and servers.**
  - Old daemons ignore `accountRouting`.
  - An old server drops `status.accounts` and the `account-wait` state. The worker
    still routes, on its defaults.
- **The meter is undocumented.** If Cursor changes it, accounts read as unknown.
  - With one account, nothing changes.
  - With several, accounts with unknown usage wait unless the owner allows them.
  - The refusal path still sets a spent account aside.
- **Terms.** `[unverified]` We found no Cursor term about one person holding
  several accounts. That is not proof that it is allowed.
  - Each account's key is added by its holder, on a machine its owner runs, for
    that owner's apps only.
  - Cloud keys keep ADR 0023/0031's scoping: a key serves only the apps its owner
    shares it with.
  - The console says this in the "Who pays" section.
- **Cloud dispatch reads one more small row set** (the pool keys' readings) per new
  agent. The meter calls run only in the spend-down cron, never in a dispatch.
- **ADR 0028 changes.** Spend-down still needs a typed expiry date, and inside
  its window it now paces by the account's own reset and cap. Its note that
  "Cursor has no API for remaining credit" was updated.

## Amendment 2026-12-07: who pays for a cloud fix (#1417)

Accepted by the lead, owner-delegated. Cloud fixes only; local workers are
unchanged.

1. **Automatic picks take turns.** Among keys at the same place (same tier and
   priority), the one that paid longest ago goes next (`byok_keys.last_used_at`,
   stamped when Cursor accepts the run). Ties keep the rule above: the earliest
   reset, then the most room. Turns never cross a tier or a priority: those
   decide whose account is billed (ADR 0023/0031).
2. **A person can choose.** Start a fix, Answer and try again, and Retry show
   "Who pays". It starts on "Mushi picks"; then come the saved accounts that can
   pay for this fix: in the app's scope, healthy, under their cap, able to reach
   the repository. The app's Integrations key is a choice too ("This app's
   Cursor connection", id `integrations`). A server without the route keeps
   today's dialogs: no field, Mushi picks. The fix cannot start before that answer is in. Only a console
   session may choose; a project API key that sends `cursorKeyId` is refused.
3. **A chosen account is never swapped.** If it can't pay, the fix stops, says
   why and asks the person to choose again. Spend-down does not send it again
   on another key.
4. **Names.** The browser gets an account's id, label and percent left, nothing
   else. A label that looks like an email address or a key reads "Cursor
   account". Someone else's universal key reads "A teammate's account". The run
   row names the payer; the pull request names it on private repositories only.
5. **"Take turns between these accounts"** (per app, off by default;
   `project_settings.cursor_turn_key_ids`). The ticked accounts count as equal
   across tiers and priorities, metered or not: the one that paid longest ago
   goes next. Health, caps and repo reach still apply. While it is on, only
   ticked accounts pay for automatic picks, so the app's Integrations key is
   not used; when none can pay, the fix stops and asks. Ticking needs an owner
   or admin of the app who may also manage that key; it is audited first. A
   person's own choice and spend-down (its own opt-in per key) are unchanged.
6. **Known limit.** Nothing is locked. Fixes started in the same second can read
   the same "paid longest ago" and land on one account (BL-271).
