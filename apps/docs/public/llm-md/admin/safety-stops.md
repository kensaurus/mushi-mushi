# Automatic safety stops

Source: https://kensaur.us/mushi-mushi/docs/admin/safety-stops

---
title: Automatic safety stops
description: Mushi Mushi pauses its own fixes, merges and local lanes when fixes keep breaking or AI spend jumps. Owners and admins reset stops or pause by hand.
---

# Automatic safety stops

**Route:** `/health?view=safety` (**Mushi Mushi health → Safety stops**).

Mushi pauses its own automatic work for an app when something goes wrong, and
tells you why. Nothing resumes until an owner or admin resets the stop with a
reason. Every trip, reset and switch change is written to the audit log. If
the audit log cannot be written, the reset or change does not happen: try
again in a minute.

## When Mushi stops on its own

Each app has its own thresholds. The defaults come from real incidents on the
hosted service: every one of these would have tripped during those incidents,
and none of them trips on a normal day.

| Stop | Trips when | Default | What it pauses |
|---|---|---|---|
| Fixes that break things | This many merges of fixes failed CI after the merge or came back as the same bug, within the window. One merge counts once, even when its pull request carried several fixes (a release train or fixes made together) | 5 in 24 hours | New fixes, cloud and local fix runs, automatic merges |
| AI spend spike | AI spend in the window is this many times the usual (the 7 days before, scaled to the window), and past the floor | 3 times, and over $5 | Same as above |
| AI spend ceiling | AI spend in the window reaches the ceiling, whatever the usual is | $25 in 24 hours | Same as above |
| Cloud fixes failing | The last runs of cloud fixes all failed | 8 in a row | Cloud fixes only |
| A local lane failing | The last runs of one local lane all failed (skipped and empty runs do not count) | 8 in a row | That lane only |

The Fixes queue shows the same stops at the top, with **Reset** and **Pause** beside each
([Fixes](/admin/fixes#what-holds-fixes-and-how-they-were-supervised)).

The window rolls, and it starts again after a reset, so the same events never
trip a stop twice. Runs older than 7 days never count toward a failure streak.
Nothing trips when the feature is first deployed unless an app is in trouble
right now.

Owners and admins can change each threshold in the console, inside fixed bounds:
window 6 to 168 hours, fixes 2 to 100, spend multiple 1.5 to 50, floor $1 to
$10,000, ceiling $1 to $100,000, failures in a row 3 to 100.

## Where the stop is checked

Mushi checks before it starts or merges any work, on the server:

- queueing a fix (from the console, Slack, Linear, the API or MCP, and automatic
  dispatch);
- the cloud fix worker, before it runs a queued fix;
- a local lane asking for its next fix;
- every merge Mushi makes, including release trains.

A database rule also refuses a new fix job or local lane claim while a stop is
open, so a path that skips the check is still held.

A person merging a pull request from the console is not held by a stop, only by
the merge switch below. An API key or MCP client is held.

If Mushi cannot read the stops (for example the database is slow to answer), it
does not start the work and says so. It tries again on the next run.

## Kill switches

Owners and admins can pause four things for one app, with a reason:

| Switch | Pauses |
|---|---|
| New fixes | Queueing any fix, by Mushi, a person or a key |
| Coding agents | Cloud fix runs and local lanes. **Fix it**, **Fix all** and a cloud **Fix selected together** start nothing and show the reason |
| Merges | Every merge Mushi makes, including one you ask for |
| AI calls | Every AI call for the app; triage falls back to simple rules |

The Mushi operator has the same four switches for every app on the platform.
A platform switch wins over an app's own.

### Widget on your sites and early access

Two more controls on this page are off until you turn them on, each saved with a
reason:

- **Turn the widget off** stops the Mushi Mushi widget on your sites, for every SDK
  version or only the one at fault. Use it if a release ever misbehaves on your site.
- **Get Mushi changes first** gives the app early access to changes in how Mushi
  Mushi holds, merges or reverts fixes. Apps without it get those changes later.

### Load freeze

The Mushi operator can freeze heavy work when the hosted database is under strain.
While it is on, **Scan now** (Security), the Supabase data check, **Retry indexing
now** and the bulk diagnosis re-runs say "Paused while Mushi is under a load
freeze" and start nothing. Through the API they answer `423 LOAD_FROZEN`
(`_shared/load-freeze-gate.ts`). Single light actions, such as one report's retry,
and reads are not paused. If the switch cannot be read, the actions run as before.
`GET /health` reports `loadFreeze`. Only the operator sets it, on this page; on a
self-hosted install the operator is you.

## Resetting a stop

Open **Health → Safety stops**, read why it stopped, fix the cause, then write a
short reason (at least 5 characters) and choose **Reset and resume**. Only an
owner or admin signed in to the console can reset. An API key cannot.

## Alerts

When a stop trips, Mushi sends one alert to the app's alert email (or its
owner), the app's Slack channel and the operator channel. It shows on Home
under **Needs you** until it is reset.

**AI budget.** If an app sets a monthly AI budget, Mushi stops AI calls when the
month's spend reaches it, and warns at 50%, 80% and 100%. If Mushi cannot read
the budget, it does not make the AI call (it no longer lets the call through).

**Default spend alert.** An app with no budget gets one alert a month when its AI
spend passes $50. It is only an alert: nothing is paused. Change the amount, or
clear it to turn it off, under **When Mushi stops on its own**.

## Behaviour trend

Every day Mushi records, per app: how many fixes the AI reviewer approved or
held, how many merged fixes broke something, AI cost per merged fix, and the
longest run of failures. The page compares the last 7 days with the 28 before
them and says in plain words what got worse. A sustained change sends one alert
per measure, at most once a week:

- the reviewer approved at least 20 points fewer fixes (with at least 10 reviews);
- the reviewer held at least 20 points more fixes;
- a quarter or more of merged fixes broke something, 15 points above usual;
- AI cost per merged fix at least doubled and is over $0.50;
- a run of failures reached the app's failure threshold.

## See also

- [Mushi health](./health)
- [Audit log](./audit)
- [Bring your own key](../security/byok)
