<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0144. A setting that lets agents do more needs a person's check

Status: Proposed (2026-12-17). Written by an agent from the owner's fifth review of the console.
Date: 2026-12-17
Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Extends: the person proof of ADR [0132](0132-high-risk-fixes-need-a-person-to-read-the-diff.md) as
amended (a fresh authenticator check, used once), from decisions on fixes to settings.

## Context

The owner's weekly reading time, N6 targets, AI budgets and Decide for me decide how much agents may do
unseen. Their routes checked the account's role and wrote an audit row. An agent using the owner's
signed-in browser passes both, and has saved such settings. Nothing in the console told those saves from
the owner's own.

## Decision

1. **A change that loosens needs a fresh authenticator check for exactly that change.** The check is made
   on the server and is stored with the setting, the old value and the new one. It opens one save. OWASP
   asks for the same: the authorization belongs to the specific action and is enforced on the server
   ([Transaction Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html)).
2. **A change that tightens never does**, so a brake is always one click away.

   | Setting | Loosens when |
   |---|---|
   | Weekly reading time | raised or cleared (with none set, nothing waits) |
   | Share kept for waiting fixes | lowered |
   | N6 targets | lowered, or set for the first time (with none set, the number never reads OK) |
   | Decide for me, merging without CI, marking local drafts ready | turned on |
   | Baseline app | chosen (going back to what the data says is free) |
   | AI spend limits | raised or cleared |
   | A release flag | moved to more apps, or for a flag that holds fixes back, to fewer |
   | Early access, per app | joined or left: it both adds what agents may do and holds some of it back |

3. **An agent's own account and an API key are refused** for a loosening change.
4. **Someone with no authenticator may still save.** The setting then reads "not verified". Requiring one
   would lock out every account that has none. If Mushi Mushi cannot read whether they have one, it
   refuses.
5. **Each setting says who set it last, when, and whether that was verified** (`setting_marks`).
   Everything saved before this has no mark, and reads "not verified".
6. **A delegated decision reads "recorded by the lead, not verified"** until the owner confirms it in the
   console with the same check (`decision_confirmations`).

## Consequences

- An agent in the owner's browser can still tighten a setting, and can still see every screen.
- A check is good for two minutes. An agent that acts in that browser inside those two minutes could
  spend it on another change. The stored change shows which one it was spent on.
- Turning fixes on for an app, its autofix mode and the quality gate's own settings are not covered yet.

## Rejected

- **Asking for a check on every save**: people would learn to approve without reading, and a brake would
  be slower than the thing it stops.
- **A release flag for this rule**: leaving early access would then switch the rule off.
