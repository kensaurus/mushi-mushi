# Ops hub (payments, releases and alerts in your team's Slack)

Source: https://kensaur.us/mushi-mushi/docs/integrations/ops-hub

---
title: Ops hub (payments, releases and alerts in your team's Slack)
description: Every app sends payments, releases and alerts to Mushi Mushi with one server key; your team's own Slack bot posts them, threads follow-ups and answers commands.
---

# Ops hub

Each app sends one event to Mushi Mushi. Mushi Mushi stores it, shows it on the console's
**Alarms** page and posts it to your team's Slack with your team's own bot.

```
your app's server ──POST /v1/ops/events (ops:write key)──▶ Mushi Mushi ──▶ Alarms page (the record)
GitHub production deploys ─┐                                      └──▶ your Slack bot ──▶ #payments
Sentry production errors ──┼──▶ (Mushi Mushi's own sources) ──────────────────────────▶ #releases
edge canaries (down / up) ─┘                                                          ▶ #alerts
```

Why a bot and not an incoming webhook: a webhook cannot thread, edit its own message,
take a button click or answer a command, because Slack returns no message id for it.
The bot can. A failed deploy and the next good one sit in one thread, and the fix edits
the original message to ✅ and says what fixed it.

Slack is the alert; Mushi Mushi is the record. Slack's free plan shows 90 days of history,
and the Alarms page keeps everything.

## What you get

- **Alarms page** (`/ops`): today's payments per currency, releases and open alerts; a matrix
  of when each app last sent each kind of event (a hatched row has never sent one); and the
  feed, with follow-ups nested under the event that opened their thread.
- **Slack messages**, one format for every kind: a line with the app's icon, name,
  category, environment (only when the sender stated it) and time; the title once, with an
  emoji (💳 payment, ↩️ refund, 🚀 release, ⚠️ warning, 🔴 urgent, ✅ resolved); for an alert,
  its status (new, open, escalated, flapping or resolved); the summary; up to four facts as
  fields (the rest on one line); and at most three buttons. A report such as a daily sales
  summary shows up to eight facts and can carry a table and a chart; its text is then small
  print at the end. A payment's amount is in its title. An alert
  gets **Acknowledge**, **Open** and a ⋯ menu with **Open in Mushi Mushi** and **Mute this
  alert for 24 h**. A release, a payment or a resolve gets **Open** and **Open in Mushi
  Mushi**: nothing to acknowledge or mute.
- **A slash command** with the name you pick (the example below uses `/kensaurus`).

| Command | Answers |
| --- | --- |
| `/kensaurus status` | Each app: last release, open alerts, open bug reports, today's CI failures. Worst first. |
| `/kensaurus sales [today\|week\|month]` | Payments by app and currency, refunds taken off. Today is since 00:00 UTC. |
| `/kensaurus releases [n]` | The last n releases (5 by default, at most 20). |
| `/kensaurus alerts` | Alerts nobody acknowledged and no resolve has closed. |
| `/kensaurus bugs` | The newest open bug reports per app, linked to the console. |
| `/kensaurus ci` | Today's CI jobs per app: passed, failed, stopped by the test machine. |
| `/kensaurus apps` | Every app and when it last sent each kind of event. |
| `/kensaurus mute <app> <2h\|1d>` / `unmute <app>` | Pause an app's messages in Slack (at most 7 days). Its events are still kept. |
| `/kensaurus help` | This list. |

Every answer is visible only to the person who typed the command.

## Slack bot

### Create a Slack app

At [api.slack.com/apps](https://api.slack.com/apps), create an app in your workspace. Give
the bot a name and icon your team will recognise.

Bot token scopes: `chat:write`, `chat:write.public`, `commands`, `reactions:write`.

### Point Slack at Mushi Mushi

In the console, open **Settings → General → Slack bot**. It shows two Request URLs with
copy buttons:

- **Slash Commands** → create your command (for example `/kensaurus`) with the first URL.
- **Interactivity & Shortcuts** → turn it on with the second URL.

Slack calls from the United States and gives a command 3 seconds to answer. If your
database is elsewhere, set the edge secret `MUSHI_FUNCTION_REGION` to its region (for
example `ap-northeast-1`). The URLs then end in `?forceFunctionRegion=<region>`, so the
function runs next to the database: about 0.2 s instead of 4 s from the US. Without it,
commands fail in Slack with `operation_timeout`.

### Save the token and the signing secret

Install the app to your workspace, then paste the **Bot User OAuth Token** (`xoxb-…`) and
the **Signing Secret** (Basic Information) into the Slack bot card. Both go into Vault; the
console only ever shows "saved". Mushi Mushi checks the token with Slack and remembers
which workspace it belongs to, so each command is verified with your team's own secret.

### Pick the channels

Paste the channel ids for `#payments`, `#releases` and `#alerts` (right-click a channel →
Copy link; the id starts with `C`). Press **Post a test** on each, then switch on
**Post to Slack**.

Only team owners and admins can change the bot. Without a bot token, a channel can fall
back to an incoming webhook (no threads or buttons). With neither, events are stored only.

## Connect an app

### Create the app's ops key

Console → **Manage apps** → the app → **Ops key** → **Create ops key**. The key carries one scope,
`ops:write`, and is shown once. It can send Ops events and nothing else: it cannot read
reports, change settings or call MCP.

### Put it on your server

The card gives copy-ready lines, for example:

```bash
supabase secrets set MUSHI_OPS_KEY=mushi_… MUSHI_API_URL=https://<project>.supabase.co/functions/v1/api
gh secret set MUSHI_OPS_KEY --body "mushi_…"
```

The ops key is a server key. A request that comes from a web page (it carries an `Origin`,
`Referer` or `Sec-Fetch-Site` header) is refused with `403 KEY_EXPOSED_IN_BROWSER`, and so
is a key that was ever used from one. Never ship it in a browser bundle or a mobile app.

### Send events

```bash
curl -X POST "$MUSHI_API_URL/v1/ops/events" \
  -H "X-Mushi-Api-Key: $MUSHI_OPS_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "category": "payments",
    "severity": "info",
    "kind": "payment.succeeded",
    "title": "New subscription",
    "body": "Pro plan, monthly",
    "facts": [{ "label": "Plan", "value": "Pro" }],
    "amount_minor": 1200,
    "currency": "JPY",
    "url": "https://dashboard.stripe.com/payments/pi_123",
    "dedupe_key": "stripe:evt_123"
  }'
```

### The event

| Field | Required | Rules |
| --- | --- | --- |
| `category` | yes | `payments`, `releases` or `alerts`: picks the channel |
| `severity` | no | `info` (default), `warn`, `urgent` or `resolved` |
| `kind` | yes | A short machine name such as `payment.succeeded`, `deploy.failed`, `refund.failed` |
| `title` | yes | The plain headline, without the app name; at most 150 characters |
| `body` | no | At most 600 characters |
| `facts` | no | Up to 8 `{ label, value }` pairs |
| `chart` | no | A small chart: `{ type, title, unit, labels, series }`. `type` is `bar` or `line`, `labels` holds 1 to 20 different names of at most 20 characters, and `series` holds up to 4 `{ name, values }` with one number per label. If Slack cannot draw it, the message posts without it |
| `table` | no | A small table: `{ columns, rows }`. 2 to 5 columns, 1 to 12 rows, one text of at most 60 characters per column in every row. The first column names the row; columns of numbers line up on the right. If Slack cannot draw it, the rows post as lines |
| `url` | no | `https://` only: the **Open** button |
| `amount_minor`, `currency` | together | The amount in the currency's smallest unit (yen, cents) and its ISO code. A `kind` with `refund` in it counts as money out. |
| `thread_key` | no | Groups an incident with its follow-ups within this app, for example `invoice:in_123` or `deploy:<repo>:production` |
| `dedupe_key` | no | A retried request with the same key from the same app stores and posts once (answers `200` with `status: duplicate`). Two apps may use the same key |
| `occurred_at` | no | ISO time, within the last 30 days |
| `sandbox` | no | `true` for a store sandbox or test purchase: answered `202` with `status: dropped` and never stored or posted, so it never reaches `#payments` or the sales totals |

Answers: `202` once stored (the Slack post happens right after), `400 VALIDATION_ERROR`,
`422 PII_REJECTED` when a field holds an email address or a phone number (send the
email's domain or a customer id instead), `429 RATE_LIMITED` above 120 events a minute
per app, `503` when the limit cannot be checked (retry).

### Threads

Events with the same `thread_key` in the same category share one Slack thread for 24 hours:
the first one is the message, the rest reply under it. An alert with no `thread_key`
threads with the same `kind` and title, so a release that fails three times in an hour is
one message and two replies. A `resolved` event replies in the thread and edits the first
message (✅ and what fixed it), however old it is, so a failed payment followed by a
recovered one, or a failed deploy followed by a good one, reads as one story. A release is
its own message unless the alert rules group the day's releases (below).

**Mute this alert for 24 h** silences that alert only: its `kind` and thread. The app's other
alerts, its releases and its payments still post. `/kensaurus mute <app>` pauses the whole
app.

### Tell reporters when a phone update is out

A phone app keeps its old code until an update reaches it, so a deploy of your website says
nothing about it. Someone who reported a bug from your phone app (the React Native, iOS, Android
or Flutter SDK, or a Capacitor app) hears "A fix is now in the app" only after your release
workflow has said that an update went out. Send this event as the last step of the workflow
that publishes a live update (OTA):

```json
{
  "category": "releases",
  "kind": "deploy.succeeded",
  "title": "Live update for iOS and Android is rolling out",
  "facts": [
    { "label": "Platform", "value": "iOS and Android" },
    { "label": "Channel", "value": "production" },
    { "label": "Rollout", "value": "every install at once" }
  ],
  "url": "https://github.com/acme/app/actions/runs/1234567890",
  "dedupe_key": "gh-run:acme/app:1234567890:ota"
}
```

- `kind` is `deploy.succeeded`, and **Platform** names iOS, Android or both. Only reporters on
  that platform are told.
- `url` is the GitHub Actions run that published the update. Mushi Mushi reads the commit from
  that run and checks that it contains the fix. The run must be on `main`, `master` or the
  repository's default branch (a `develop` or `staging` branch does not count), in a repository
  whose jobs show on the [CI runners](/admin/ci) page.
- You publish from another CI, or by hand? Leave out `url`, or link your own release page, and add
  a **Commit** fact with the full SHA of the commit you published:
  `{ "label": "Commit", "value": "<git rev-parse HEAD>" }`. The commit must be on GitHub, in the
  repository the fix was merged in.
- **Channel** can be left out. Any value but `production` does not count.
- **Rollout** can be left out. An update for fewer than 100% of installs does not count.

If you roll out in steps, reporters hear at the step that reaches every install: send the event
once more then, because steps below 100%, other channels and updates whose commit Mushi Mushi
cannot read do not count.

Without this event, the reporter hears 7 days after the merge: "A fix for your report was merged
7 days ago. Tap to tell us if it works for you."

### Alert rules

Alarms → Team Slack bot → **Alert rules** decides what reaches Slack, and when. With the rules on,
one problem is one Slack message:

| Rule | Default | What it does |
|---|---|---|
| Repeats | always | A repeat of an open alert edits its message. The status line counts it ("seen 5 times"). Nothing new posts |
| Flapping | 6 h window for new teams; teams set up before it keep "new message" | A failure soon after its own fix reopens the same message ("Flapping · failed 12 times"). Nothing new posts. Change it with **When a resolved alert happens again**: a new message, or reopen within 1 hour, 6 hours or 1 day |
| Failed deploys | always | The app's next successful deploy turns the failed-deploy message ✅ and names what fixed it |
| Releases | one message per app per day | Later releases that day edit the day's message. It lists each change once, with where it went (web, app update, store), under New and Fixed, with upkeep in a part you open. Or choose one message per release |
| Warnings and info alerts | daily digest | They wait for one digest at the hour you pick: a table of what is still open (with its app and how often it was seen), then a part you open with what cleared by itself. Urgent alerts always post |
| Quiet hours | off | Non-urgent alerts wait until the quiet hours end, then go out as one message. Escalations about errors, deploys, payments and drift wait too; a stopped service or a site that is down still escalates |
| Escalation | off | An urgent alert that nobody acknowledged and that is still open gets one reply: after the time you pick, after two failed runs in a row, or after an hour of flapping. The reply mentions a person, @here or @channel. It is updated when somebody acknowledges the alert or it resolves |

Every alert message has a status line, a line on why it matters, and one main button:
**Open in Mushi Mushi**. **Run a test incident** sends a marked test alert through open,
repeat and resolve, so you can see one message change in your own Slack.

## Mushi Mushi's own sources

For teams with the Slack bot on, Mushi Mushi adds these with no app code:

| Source | Becomes | Needs |
| --- | --- | --- |
| A GitHub production deployment (`deployment_status`) | `releases` "`<sha>` is live in production" with the commit subject; a failure is an urgent `alerts` event, resolved by the next good deploy. When the app posts its own release for the same commit (a `Commit` fact) within 30 minutes, only the app's post stays. Production is GitHub's own flag for it, or an environment named `Production`, `prod` or `Production – <site>`, as Vercel names it in a repo with several projects; each such site has its own alert thread, and a commit that goes live on several sites posts once | The repo connected through the Mushi Mushi GitHub App (a personal token does not receive deployment events) |
| A new Sentry issue at level error or fatal, or a regression ("Regressed: …", with the first-seen date) | `alerts`, threaded per issue; resolving it in Sentry posts the resolve. The title is the error's first line, at most 120 characters, with any JSON moved into the body | Sentry connected (webhook or auto-import). Events from another environment than production are skipped; an event with no environment shows "Environment: not set", never production. |
| An edge canary going down (second failed run in a row) and back up | urgent `alerts`, then `resolved` in the same thread | Edge canaries set up for the app |

Names and email addresses in these are cut down to the email's domain before they are
stored or posted.

## Privacy

- Events from an app must not carry personal data: an email address or a phone number in
  any text field is refused with `422 PII_REJECTED`.
- Secrets (bot token, signing secret, webhook URLs) live in Supabase Vault. The API never
  returns them.
- Acknowledge records a Slack user id (`slack:U…`) or `console`, never a name.
