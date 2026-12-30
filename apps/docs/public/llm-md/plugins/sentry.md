# Sentry

Source: https://kensaur.us/mushi-mushi/docs/plugins/sentry

---
title: Sentry
description: Two-way Sentry integration. Sentry errors land in the Mushi Mushi queue, merging a fix resolves the issue, and an optional plugin copies triaged reports back.
---

# Sentry plugin

Already use Sentry? Keep it. Mushi Mushi puts your Sentry errors in the same list as your
users' reports and explains each one in plain English, with a prompt for the fix. When the
fix is merged, the Sentry issue is resolved too. Not sure you need both? Read
[instead of Sentry, or next to it](/use-cases/sentry-alternative#instead-of-sentry-or-next-to-it).

Setting it up takes four steps, below. The rest of this page is detail for later.

## Route Sentry errors into Mushi Mushi (inbound)

No plugin needed. This is built into the hosted API:

1. In Sentry: **Settings → Developer Settings → Custom Integrations → Create
   New Integration → Internal Integration**. Set its webhook URL to the
   **Receive URL** shown on the Mushi Mushi Sentry card
   (`<api>/v1/webhooks/sentry?projectId=<your-project-id>`), subscribe to the
   **issue** resource, enable **Alert Rule Action**, and give it **Issue &
   Event: Read & Write**.
2. In the Mushi Mushi console, open **Integrations → Sentry** and paste the integration's
   **Client Secret** as the **Webhook secret**, plus your org slug, project
   slug and auth token. Sentry signs every delivery with that secret
   (`Sentry-Hook-Signature`, HMAC-SHA256 of the body); Mushi Mushi also requires a
   fresh `Sentry-Hook-Timestamp` and drops a `Request-ID` or body it already
   accepted.
3. To route alerts too: **Alerts → Create Alert Rule** (issue alert) → action
   **Send a notification via** your internal integration.
4. Fire a test alert. The error lands in **Bugs** with a `via Sentry` badge,
   a plain-English diagnosis, and a dispatchable fix.

Issues that already exist never fire again. Pull them in with **Import** on
the Sentry card, the `import_sentry_issues` MCP tool, or
`POST /v1/admin/projects/<id>/sentry/import` with
`{ "issueIds": ["WEB-12"] }` (ids or short ids, at most 10) or
`{ "query": "is:unresolved", "limit": 5 }`.

For a whole backlog, add `"sinceDays": 30` and `"limit": 10`, then send the
`nextCursor` from each answer back as `"cursor"` until it comes back `null`.
Running it again is safe: issues already imported answer `linked`. If one app
reports to two Sentry projects (say a frontend and a backend), list the second
in `sentry_extra_project_slugs` and pick it with `"sentryProject"`.

In the console, all of this is on the Sentry card:

- **More Sentry projects** (edit the card) takes up to 10 extra project slugs,
  comma-separated. It saves `sentry_extra_project_slugs`; clearing the field
  removes them. Over the API, send a string array to
  `PUT /v1/admin/integrations/platform/sentry`
  (`{ "sentry_extra_project_slugs": ["sbc-be"] }`; `[]` or `null` clears it).
- **Import existing Sentry issues** has a Sentry project picker (shown when
  more than one project is configured) and a **Seen in** choice (any time, or
  the last 7, 14, 30 or 90 days). A windowed search imports 10 at a time;
  **Load next page** repeats the same search from where the last page ended
  until Sentry has no more.

### How it behaves

- **Deduped per Sentry issue**: repeat alerts land on the same report;
  re-importing a linked issue returns the existing report.
- **Regressions reopen**: an alert for an already-fixed report flips it to
  `reopened` and bumps the regression counter instead of filing a duplicate.
- **Resolves both ways**: when a Mushi Mushi fix PR merges, Mushi Mushi resolves the
  linked Sentry issue through the Sentry API (`resolvedInNextRelease`, else
  `resolved`) and comments the PR link; the fix commit also carries
  `Fixes <SHORT-ID>` for Sentry's GitHub integration. A failed resolve shows
  on the fix timeline. `action: resolved` from Sentry resolves the linked
  Mushi Mushi report.
- **Fix context**: the files named in an imported issue's stack are indexed
  right away, and codebase sweeps index stack-frame files of open
  Sentry-linked reports first.
- Your Sentry **alert rules are the first noise filter**: only alerts you
  route at the webhook are ingested. Sentry User Feedback submissions are also
  ingested on the same endpoint.

### How the two stay in step

Sentry errors flow **into** the Mushi Mushi queue, and fixes flow **back**. Merging a fix resolves the linked Sentry issue, and
resolving in Sentry resolves the linked report. With the webhook below that
happens at once; with only the automatic import set up (no webhook), Mushi Mushi
checks open reports' Sentry issues every 15 minutes and closes the ones you
resolved (by hand, or with a commit, pull request or release). Sentry's own
resolves leave the report open: auto-resolve by age and a metric alert that
cleared mean the bug went quiet, not that it was fixed. So does an issue you
archive (ignore). Reopening a report in Mushi Mushi reopens its Sentry issue
too. The outbound plugin below also copies triaged Mushi Mushi reports into
Sentry.

### Only your app's issues

A Sentry internal integration sends **every** Sentry project's issues in your
organization to its webhook URL, whichever `projectId` the URL names. Mushi
Mushi files an issue only under the app whose Sentry project it is:

- the issue's Sentry project (from `data.issue.project.slug`, the project in
  an issue alert's `data.event.url`, or a user feedback's project) is this
  app's **Sentry project slug**
  or one of its **More Sentry projects**: filed here;
- another app in the same Mushi Mushi organization with the same Sentry
  organization lists it: filed under that app instead;
- nobody does, or two apps both list it: not filed. Mushi Mushi answers 200
  (so Sentry does not retry) and counts it on the Sentry card.

Two cases keep working as before: a delivery that names no Sentry project,
and an app with no Sentry project slug set (unless another app lists the
slug). So set the Sentry project slug on every app that shares an
integration. The same check guards writes back to Sentry: Mushi Mushi never
resolves, archives, reopens or comments on an issue from another app's
Sentry project. The Seer webhook and the automatic import follow the same
rule.

### Noise: guesses, filters and minimums [#noise-signals-filters-and-minimums]

Some Sentry issues are not bugs you fix from a stack. These go to
**Trouble nobody reported** instead of Bugs: listed for 14 days, given the
quick first check, never diagnosed or counted against your plan unless you
promote one.

| Kind | Default | Setting |
| --- | --- | --- |
| Rage and dead clicks or taps | always kept out of Bugs | none |
| Web vitals: "Poor INP", "Poor LCP", "Poor CLS", "Poor FCP", "Poor TTFB", "Poor FID" | kept out of Bugs | **Keep slow pages out of Bugs** |
| Titles containing text you name (for example `Failed to download from`, `Gateway Timeout`) | none | **Also keep out of Bugs: titles containing** (up to 20, not regular expressions) |
| Seen fewer times, or by fewer users, than your minimum | no minimum | **Events / Users before it is a bug**. It becomes a bug, and is diagnosed, when the 15-minute automatic import shows it reached the minimum |

Only the automatic import checks the minimum again. Sentry's alerts carry no
event or user counts, and its issue webhooks fire once, when the issue is
created. So with the automatic import off, an issue under your minimum stays
in **Trouble nobody reported** and leaves after 14 days unless you promote it.

Two optional filters leave issues out entirely (off by default, so every
error is filed): **Lowest level to file** (debug, info, warning, error,
fatal) and **Only these environments**. Issues you import by hand are always
filed as asked.

Nothing disappears silently: the Sentry card lists how many issues of each
kind were not filed as bugs in the last 30 days. The settings are on the
Sentry card under **What Mushi files from Sentry**, or
`GET`/`PUT /v1/admin/projects/<id>/sentry/policy`:

```json
{
  "webVitalsAsSignals": true,
  "titlePatterns": ["Failed to download from"],
  "minLevel": null,
  "minEvents": 3,
  "minUsers": null,
  "environments": ["production"],
  "verdictComments": true,
  "archiveNotActionable": true,
  "assignee": "team:12"
}
```

### When a fix agent opens no pull request

A fix agent (a cloud agent, `mushi work` or your editor through MCP) can end
with a verdict instead of a PR. Mushi Mushi tells Sentry:

| Verdict | In Mushi Mushi | On the Sentry issue |
| --- | --- | --- |
| Already fixed | The report is resolved. If another attempt's PR is still open, it waits, and resolves when that PR closes without a merge | Resolved, with a comment |
| Nothing in the code explains it | The report stays as it is | Archived until it escalates (**Archive it in Sentry when nothing in the code explains it**, on by default) and a comment with the reason and the report link |
| Needs a person | The report stays as it is | A comment with the reason and the report link, once per issue; assigned to **Assign issues that need a person to** when set (`user:<id>`, `team:<id>`, a username or an email) |
| The code is in another repo | The report stays as it is | A comment, never archived. If the issue belongs to another app's Sentry project, it is filed under that app |

Comments and archiving are on by default for every project. Turn them off
with **Say why on the Sentry issue** and **Archive it in Sentry when nothing
in the code explains it**. Each outcome shows on the report's fix timeline;
a refused call is tried again on the next verdict. The token needs
`event:write`. The reason is scrubbed of personal data before it is posted.

From your editor, record a verdict with the MCP tool `submit_fix_result`:
set `verdict` and put the reason in `summary`. Branch and file stats are not
needed then.

Mushi Mushi never writes to an issue it cannot place. When your app has a
Sentry project slug set and Mushi Mushi cannot confirm an issue's Sentry
project (no token, or Sentry did not answer), nothing is written; it asks
again next time.

## Copy Mushi Mushi reports into Sentry (outbound plugin)

Everything above is built in. The plugin is only for the other direction:
copying the bugs your users report through Mushi Mushi into Sentry, so they sit
next to your Sentry errors. You run it on your own server.

1. Start the plugin where Mushi Mushi can reach it over public HTTPS:

   ```bash
   npm i @mushi-mushi/plugin-sentry
   export MUSHI_PLUGIN_SECRET=...   # must match the signing secret in step 2
   export SENTRY_DSN=...
   export SEVERITY_THRESHOLD=high   # optional: low | medium | high | critical
   # Optional: resolve the matching Sentry issue on fix.applied
   export SENTRY_AUTH_TOKEN=...     # event:admin + project:read
   export SENTRY_ORG_SLUG=acme
   export SENTRY_PROJECT_SLUG=web
   npx -p @mushi-mushi/plugin-sentry mushi-plugin-sentry
   ```

2. In the console: **Marketplace → Sentry Mirror → Install**. Set the
   webhook URL to `https://<your-host>/mushi/webhook`, and use the form's
   signing secret (Mushi Mushi generates one) as `MUSHI_PLUGIN_SECRET`.

## Package

[`@mushi-mushi/plugin-sentry`](https://www.npmjs.com/package/@mushi-mushi/plugin-sentry)

## Events

| Event | Action |
| --- | --- |
| `report.classified` (severity ≥ threshold, default `high`) | Capture a Sentry event fingerprinted `['mushi', projectId, reportId]`. The plugin can attach the report as Sentry User Feedback instead when the event carries `report.sentry_event_id` and an auth token is set, but Mushi Mushi does not put `sentry_event_id` in the event today |
| `fix.proposed` | Capture an `info` event, only with `MARK_IN_PROGRESS=true` |
| `fix.applied` | Capture an `info` event tagged `mushi.fixed=true`; with an auth token, resolve the matching Sentry issue. The PR link is attached as the `mushi.pr_url` tag |
