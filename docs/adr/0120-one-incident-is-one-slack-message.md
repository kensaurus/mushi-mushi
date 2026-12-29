# 0120. One incident is one Slack message

Status: Accepted (2026-12-05). The owner asked whether Mushi's Slack notifications were
noise: "notifications without proper filtering, grouping, escalation or metadata or
status or important CTA is just noise". The owner delegated design and approval to the
lead and its agents.
Date: 2026-12-05

Amends the Ops hub (docs/execplans/ops-hub-slack.md: threads, resolves, Acknowledge,
Mute) and the team report cards (`classify-report`, `fast-filter`, `team-notify`).

## Context

A 14-day audit (2026-11-21 to 12-05) of what Mushi posted to Slack:

| Source | Posts | What we found |
|---|---|---|
| Releases (`deploy.succeeded`) | 676 | 48 a day, one message each; nothing to act on |
| A failing service on one host (`service.down` / `service.recovered`) | 248 | ONE cause. A timer unit failed every 30 minutes for 2.5 days. Each failure was a new top-level message, because the "running again" between them closed the incident. The real outage was buried |
| New Sentry issues | 72 | Only 19 resolve posts, while ~60 were resolved in Sentry: ~40 messages stayed red. Many had 1 event and 0 users. The same issues also posted as report cards |
| Failed deploys | 20 (9 incidents) | Every one was followed by a green deploy (median ~25 min). None was resolved, so all stayed red |
| A provider rejecting a key | 11 | One recurring cause; the sender used a new thread key each time |
| Report cards to the team channel | 312 | 60% came from automated screen reviews, and 94% of those were never opened |

Across 1,101 Ops posts, **0** were acknowledged. The owner works through agents and the
console, not Slack buttons, so the zero says the buttons carried no value. It does not
mean the alerts were ignored.

Practice we follow:
- Google SRE, *Monitoring Distributed Systems*: every page should be actionable and
  should need a human's judgment; anything else is a ticket or a report.
  <https://sre.google/sre-book/monitoring-distributed-systems/>
- PagerDuty alert de-duplication: a trigger with the same key joins the open alert; a
  resolve closes it; after the resolve, the same key opens a NEW incident.
  <https://docs.pagerduty.com/developer/send-alert-event>,
  <https://docs.pagerduty.com/incident-management/incidents/alerts>
- Escalation policies (PagerDuty, Opsgenie): escalate only what nobody has
  acknowledged within a set time, and only once per step.
- Slack Block Kit: `chat.update` edits a posted message in place
  (<https://docs.slack.dev/reference/methods/chat.update>), and a set of buttons should
  have at most one `primary` style
  (<https://docs.slack.dev/reference/block-kit/block-elements/button-element>).

## Decision

With a workspace's alert rules on (`ops_slack_settings`, migration
`20261205600000_ops_alert_rules`, set in the console under Ops → Team Slack bot → Alert
rules):

1. **One incident is one message.** A repeat of an open alert, matched by its thread
   key or fingerprint, edits the incident's message and posts nothing.
   - The message's status line counts each repeat: `🔴 Still open · seen N times · last
     <time>`.
   - The 24-hour repeat window counts from the incident's last event, so an incident
     that keeps happening stays one message.
2. **Flapping is one incident.** A failure within `reopen_window_min` (default 6 h) of
   its own resolve reopens the same message and posts nothing new.
   - Its status line reads `🔁 Flapping · failed N times since …`.
   - The first resolve of a normal incident still replies in its thread. A flapping
     incident's resolves only edit the message: `✅ Resolved … · came back N times`.
   - This differs from PagerDuty, where every trigger after a resolve opens a new
     incident. The 248-post case is exactly what that rule does to a flapping check.
3. **A green deploy resolves the app's open "deploy failed" incidents.** It records a
   `deploy.recovered` resolve whose title says what fixed it, so the red message turns ✅.
4. **Releases: one message per app per day** (`release_mode = 'daily'`, the default).
   - The day's first release posts. Later releases of that day edit it: the newest
     release becomes its title, with the day's list underneath.
   - The list shows one line per commit; an app's own post wins over Mushi Mushi's
     GitHub post for the same commit.
   - `'each'` keeps one message per release.
5. **Low priority waits** (`warn_delivery = 'digest'`, the default).
   - A new warning or info alert is held and goes out in ONE daily digest at
     `digest_hour` in the workspace's `timezone`. The digest is grouped by app, and each
     line shows its count and whether it is still open.
   - During quiet hours (`quiet_start_hour`–`quiet_end_hour`), non-urgent alerts wait,
     and are sent as one message when the quiet hours end.
   - Urgent alerts and resolves always post.
   - An urgent event in a thread that is waiting for the digest (a held warning that
     turns into a regression) posts its own message.
6. **Escalation only when unacknowledged** (`escalate_after_min`, off by default; 5 to
   1440 minutes).
   - Applies to an urgent incident that is still open, nobody acknowledged, and had an
     event in the last day.
   - It escalates when the first of these happens:
     - it has been open longer than `escalate_after_min`;
     - it failed two runs in a row without recovering;
     - it has been flapping for over an hour.
   - It then gets ONE thread reply, also shown in the channel, mentioning `escalate_to`
     (a member, `@channel` or `@here`), and its status line says "escalated".
   - A 5-minute sweep (`api-loop/v1/internal/ops/sweep`) runs escalations, the digest
     and the quiet-hours flush.
7. **Every alert message carries:**
   - its app;
   - its severity mark;
   - the status line, which includes who acknowledged it and whether it escalated;
   - a fixed "why it matters" line per kind;
   - **one primary button, "Open in Mushi Mushi"**, which opens the incident in the
     console. Acknowledge comes second; the source link and Mute sit in ⋯.
8. **Report cards.**
   - Findings from automated checks (`ux_scorecard`, `code_audit`, `site_audit`,
     `sentry`) below high severity post no card unless the project turns on "Findings
     from automated checks" (`notification_prefs['report.automated']`). Reports from
     people still post, and so do automated findings of high or critical severity.
   - The week's held findings go out as ONE message on Mondays at the digest hour,
     counted per app with the top three titles.
   - When a report closes anywhere, its card is rewritten to say so
     (`markReportCardClosed`).
   - The operator's env Slack bot posts only for projects the operator owns
     (`isOperatorProject`). A project with no Slack of its own gets no card from it.
9. **Sentry.**
   - Every Sentry resolve reaches the Ops hub, so the alert turns ✅. That covers an
     issue with no linked report, a report already closed in Mushi, and Sentry's own
     resolve-by-age.
   - A delivery that names no Sentry project is attributed by asking Sentry's API
     which project the issue is in, never by the shared webhook URL it arrived at.
     The ADR 0076 guard accepted such deliveries wherever they arrived.
10. **Alerts that used to send nothing.** An hourly part of the sweep reports:
    - a Mushi Mushi cron still "running" an hour after it started: urgent, one alert
      per stuck run, to the operator;
    - a Mushi Mushi cron whose last two runs or more failed: low, once per streak and
      week, to the operator (added 2026-12-24). A single failure is not raised;
    - a drift finding open for more than 7 days: low, once a week, into the digest;
    - people who have waited over a day for an answer: low, one line for all apps, into the
      digest, when somebody new waits and again each week (added 2026-12-24 at 3 days and
      once a week; changed 2026-12-30, when their reports stopped expiring, ADR 0104). Not
      counted: sample data, a report put off, one whose fix waits to go live, and one where
      the last word is ours;
    - apps where nobody opened any answer for two weeks: low, once a week, into the digest
      (added 2026-12-30). The line says only that they are not read, never why.

    Every five minutes, not only at the digest (added 2026-12-30): a report one of our SDKs
    sent and the server refused is urgent, one message per app and day. The sweep reads the
    counter of refusals, so report intake does not carry the chat code. A workspace without an
    alerts channel gets it in the chat of the app. Its ping to a person waits for the morning.
11. **The email digest.** The daily digest across apps can also go by email. It lives
    in the console under Portfolio → Digest, and the Alert rules section links to it.
12. **"Run a test incident"** in the console sends one marked test alert through open →
   repeat → resolve. It reports each step, so a person sees the rules work in their own
   Slack: one message, edited in place, then resolved.

A settings row from before the migration has no rule columns, so the old behaviour
holds (`rulesFrom` → `LEGACY_RULES`). The code reads the new columns as optional, so a
deploy can land before the migration.

## Amendment (2026-12-24): messages read from the top, and the night is quiet

The owner asked for the messages to be more visual, easier to read and better written.
What we found in 14 days of posts: all 8 Sentry regressions escalated, some of them in the
middle of the night, and 0 alerts were acknowledged; "Still open, escalated" replies stayed
in the channel after the fix; one change shipped to web and to the phones was listed as two
releases; titles were commit hashes.

1. **Escalation waits for the morning when the morning is soon enough** (amends point 6).
   During quiet hours, an urgent alert of kind `sentry.*`, `deploy.*`, `payment.*`,
   `dispute.*` or `drift.*` escalates when the quiet hours end. A stopped service, a site
   that is down and every other kind still escalate at night. The alert itself always posts
   at once.
2. **An escalation reply is kept up to date.** Its Slack id is stored
   (`ops_events.escalation_ts`). A resolve or an Acknowledge edits the reply; if Slack
   refuses the edit, the reply is deleted.
3. **The status line sits right under the title** (amends point 7): 🆕 New, ⏳ Still open
   (seen again), 👀 Open (somebody acknowledged it), 🔺 Open, escalated, 🔁 Flapping, ✅ Resolved.
4. **The day's release message lists changes, not deploys** (amends point 4). Posts about
   the same commit, pull request or text are one line, with a mark for each place it went:
   🌐 web, 📱 app update, 🏪 store. The lines are lists under New, Fixed and Also out;
   Upkeep is a part the reader opens.
5. **The digest starts with its result**: how many to look at and how many cleared by
   themselves. What is open is a table (what, app, seen); what cleared is a part the
   reader opens.
6. **Reports can carry a chart and a table.** `POST /v1/ops/events` takes an optional
   `chart` (line or bar) and `table`. The report's text is then small print below them.
   **Cards use Slack's newer blocks** (`table`, `container`, `data_visualization`; built in
   `slack-rich.ts`) only where a plain version exists: if Slack refuses a card, it is sent
   again with tables as lines, closed parts opened and no chart. A nicer card never costs
   an alert. Tiles made of `card` blocks were tried in Slack's Block Kit Builder and
   dropped: three of them wrap and take more room than the chart.
7. **A report card leads with what broke**, then how bad and where. An unknown cause, the
   SDK version and the session id are left out; they are on the report's page. A report
   that came from Sentry labels its address as the Sentry issue. It was already in the
   card, shown as if it were the affected page.
8. **App names are never turned into links**: mrkdwn on event, digest and report cards is
   `verbatim`, or Slack links an app called glot.it to a website. What code wrote (an error line, a
   version, a commit, a provider's id) is set as code, and a payment's amount is in its title.

## Operator bot scope

The env bot posts into the operator's own Slack workspace, so it posts only for
projects owned by a user in `MUSHI_OPERATOR_USER_IDS`, and fails closed when that
list is empty (`slack-operator-fence.test.ts`). A report card carries, by field type:
- the project's name;
- the report's category and severity;
- the AI-written title and summary, and the root-cause line;
- the page address the report was sent from;
- a pseudonymous reporter label;
- buttons that link to the console, which needs the project's own sign-in.

It never carries a screenshot, the reporter's name or email, console or network
logs. The only Sentry link is the source address of a report that came from Sentry.

## Upgrade (2026-12-05)

Mushi is a public project, so a workspace that already had Slack set up keeps its old behaviour:
the migration fills its row with `release_mode = 'each'`, `warn_delivery = 'post'` and
`reopen_window_min = 0`. The defaults in points 2, 4 and 5 apply to workspaces set up from then
on. An owner moves an existing workspace to them under Ops > Slack. Repeats of one open incident
edit its one message for every workspace (point 1).

An app that already posted to a team channel (Slack, Discord or Teams) keeps its cards for
automated findings below high: migration 20261205190000 writes `report.automated = true` for it,
unless it had chosen a value. Apps set up later start with it off.

## Consequences

- Expected volume for the audited 14 days:
  - releases: about 9 apps × 14 days ≈ 126 posts, down from 676;
  - the flapping service: 1, down from 248;
  - failed deploys: 9 messages, all closed ✅;
  - Sentry warnings: about 14 digests, down from 72 posts.
- A warning can now wait up to a day. An urgent alert, a regression or a fatal error
  still posts at once.
- Customers without the Ops hub no longer get a card for a Sentry-sourced report by
  default. Sentry's own alerts and the console still have it, and one toggle turns the
  cards back on.
- Senders must keep a stable thread key per cause. The kensaur.us key-rejection sender
  (`provider:N`) breaks grouping and is fixed at the sender, not in Mushi.

## Rejected

- **PagerDuty's "a new incident after each resolve" for flapping checks**: it produced
  the 248 posts.
- **A new top-level message for every update**: the owner asked for updates to edit the
  same message.
- **Escalating every unacknowledged alert by default**: with 0 acknowledgements, it
  would page on every alert. Escalation is opt-in, and auto-resolve shipped first.
- **Generated "why it matters" text**: one fixed line per kind cannot be wrong.
