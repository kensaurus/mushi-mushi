# What went live

Source: https://kensaur.us/mushi-mushi/docs/admin/releases

---
title: What went live
description: The page "What went live" in Mushi Mushi drafts a changelog for each version from the bug reports marked fixed, crediting the users who reported them.
---

# What went live

**Route:** `/releases` (sidebar: **Ship › What went live**; formerly Releases)

The page "What went live" in Mushi Mushi drafts changelogs for each version of your app,
crediting the reporters whose bug reports were fixed. Publishing tells each credited
reporter that their fix shipped.

The page answers three questions in order: what is live, what went out in it, and did it work.

## What is live

The first section reads the deploys Mushi Mushi already records for your app: GitHub
deployments to production, and deploy workflow runs on `main`, `master` or your repo's default
branch. A default branch such as `develop` or `staging` does not count: its deploys usually go to
a test environment. The page makes no GitHub call when it opens.

- **What is live** is the newest deploy that worked, named by its version, or by its commit
  when the deploy recorded none, with the PR it came from when Mushi Mushi knows it.
- A version a bug report carried is shown under it as "seen in a bug report". It can be days
  old, so it is never called the live version.
- **Merged, not live yet** lists fixes that merged with no deploy seen since. Each opens its
  report.
- **Deploys, last 30 days** lists one row per deploy, newest first: **OK**, or **Needs you**
  when its deploy run failed (with a link to the run). Each row shows its commit, its PR, and
  the fixes it carried, each **Live** (in production) or **Confirmed** (in production and proved
  to work). Click a fix to open its report.

From a terminal, `mushi releases deploys` prints the same answer.

## Release notes

Below the deploys are your release notes. Their status line counts drafts and published notes;
**Bugs marked live, all time** counts the same bugs as the Live chip on Bugs: closed as fixed, not
necessarily confirmed.

The tabs are **Drafts**, **Published**, **Draft** (generate a new one), **Next to ship** and
**App stores**.

---

## What it generates

For a new draft, Mushi Mushi:
1. Collects up to 50 reports marked **fixed** in the report window (30 days by default)
   that no earlier published release already shipped.
2. Asks the AI to write a user-facing changelog: a short summary and a **Bug fixes**
   list, each line crediting the reporter.
3. Records a credit for each reporter.

### The AI mark on drafted notes

Notes the AI wrote are marked, as the EU AI Act (Art. 50) requires:

- The release stores `ai_generated: true` and the `ai_model` that wrote it.
  That record stays after any edit.
- The draft shows **Drafted with AI** in the console. Your users get
  `ai_label: "Drafted with AI"` and `ai_notice` ("AI-generated: Mushi Mushi's AI
  wrote these release notes.") with each release from `GET /v1/sdk/me/credits`,
  until a person edits the changelog; the response then also carries the
  `X-Mushi-AI-Generated` header. Show the label or the line wherever your app
  shows the notes.
- Saving a changed changelog from the console counts as a person's edit and
  records who made it (never sent to your users). A save that changes nothing,
  or an edit through an API key or MCP client, does not clear the label.
- If the AI call fails or returns no text, the draft is the plain list of fixed reports and
  carries no AI mark. Automatic releases never use the AI.

---

## Creating a release

1. Open the **Draft** tab.
2. Enter the **Version** (e.g. `1.2.3`) and, if you like, a **Title (optional)**.
3. Set the **Days to look back** (30 by default).
4. Click **Generate draft with AI**.
5. Open the draft under **Drafts**, edit the **Changelog** and click **Save draft**.
6. Click **Publish + notify** and confirm.

The same steps work from a script or an agent with an API key: reads
(`GET /v1/admin/releases`, `/stats`, `/:id`) take `mcp:read`; drafting,
editing, deleting a draft and publishing take `mcp:write`. Publishing messages
every credited reporter, so give a key `mcp:write` only where you would let it
do that. A key bound to one project only sees that project's releases. An
account-level key reaches every project you can reach, with your role in each:
it opens any release in those projects, and `/stats` needs the project named
with `project_id` (or the `X-Mushi-Project-Id` header).

---

## Release automatically when you ship

Off by default. Turn on **Release automatically when you ship** on the
page "What went live" (project admins only, or
`PATCH /v1/admin/settings { "auto_release_enabled": true }`). From then on,
any of these ships a release on its own:

| Trigger | Where it comes from | Version reporters see |
|---------|---------------------|-----------------------|
| A GitHub release is **published** (not a draft or pre-release) | The Mushi Mushi GitHub App on the repo, subscribed to **Releases** | The tag, e.g. `v2.4.1` |
| A **production** deployment succeeds (`deployment_status` = success) | The Mushi Mushi GitHub App, subscribed to **Deployment statuses** | The deployed tag, or the short commit sha |
| Your CI posts `release.published` | `POST /v1/ingest/recipe/events` with an agent key (`mcp:write`) kept in CI secrets | The `version` you send |

```bash
curl -X POST "$MUSHI_API_URL/v1/ingest/recipe/events" \
  -H "X-Mushi-Api-Key: $MUSHI_CI_KEY" -H "Content-Type: application/json" \
  -d '{ "events": [ { "type": "release.published", "targetId": "web", "version": "2.4.1" } ] }'
```

For each trigger, Mushi Mushi:

1. skips it if a release with that version already exists;
2. skips it if no report was marked fixed since the last published release
   (a deploy with nothing fixed makes no release);
3. skips it while another automatic draft is open (see below);
4. drafts the release from those reports and publishes it, so each reporter
   gets one "your fix is live" message and credits are stamped once
   delivered.

An automatic release is published without anyone reading it first, and report
summaries come from your users. So its notes are not written by AI. Each fixed
report becomes one line, with markdown escaped and links removed.

Only one automatic draft can be open per project, so a GitHub release and the
deploy it triggers cannot both announce the same fixes. If publishing fails
before the release goes live, the draft stays under **Drafts**, and
auto-release pauses until you publish or delete that draft. The
auto-release card on that page says so and links to it. If the
release went live but messaging reporters failed part-way, the log says the
release is published and some reporters were not told.

The version must be a plain tag, semver or sha (letters, digits, `.`, `_`,
`+`, `-`, at most 64 characters), because reporters see it.

Send `release.published` with an agent key that has `mcp:write`, minted with
`mushi login` or in the console and kept in CI secrets. A key that cannot
release still has its event recorded, and the answer gives the reason:

| Key | `autoReleaseSkipped` |
|-----|----------------------|
| The public SDK key (`report:write`), even one used only from a native app | `key_lacks_mcp_write` |
| An `mcp:write` key that a web page has ever sent | `browser_exposed_key` |

One request releases at most once, for its last `release.published` event. The
answer gives that version in `autoReleaseVersion` and lists any others in
`autoReleaseIgnoredVersions`.

---

## Next to ship: the fixes that merge next [#batch-tab-what-ships-next]

The **Next to ship** tab shows, for each repo, the release train that is running now or
leaves next. A release train collects your approved fix pull requests and merges
them together, so they ship as one deploy. The tab only reads: re-run, merge and
remove fixes from [Fix progress](/admin/pipeline).

- **Each fix** shows whether it rides or waits, the AI review's verdict at its current
  commit (the console labels it **Opus**), its CI, and why it waits.
- **Rules to ride** count how many fixes pass each rule: Opus said merge at the
  current commit, not a draft, its own CI is green, it did not keep failing trains
  at that commit, and it is not urgent (urgent fixes merge on their own).
- **Database migrations** lists migration files in the fixes' changes. Mushi Mushi looks
  in the folder your app recipe names (`data.migrationsDir` in
  `mushi.recipe.json`), or else in `supabase/migrations`, `prisma/migrations` and
  `migrations`. Mushi Mushi never runs them; apply them when you deploy. If a change could
  not be read, the list says it may be incomplete.
- **Deploy after the last train** says whether the merge commit was seen running, or
  a deploy was seen after the merge. With no deploy in 14 days it links to the
  [setup gap](/admin/onboarding#setup-gaps) that explains why reporters are not
  told.

```bash
GET /v1/admin/release-batch?projectId=   # one app, or every app you can open
```

---

## Release fields

| Field | Description |
|-------|-------------|
| **Version** | Tag or semver string |
| **Title** | Optional title (e.g. "Performance update") |
| **Changelog** | Markdown body (AI-drafted for a manual draft, editable) |
| **Credits** | The reporters credited, with whether each was **notified** or is **pending** |
| **Published at** | When the release was made public |

Published releases are not exposed through an SDK method; reporters hear about them
through the widget's notifications.

---

## Related pages

- [Fixes](/admin/fixes) — the pull requests behind the fixed reports
- [Answers to reporters](/admin/notifications) — the messages reporters receive
- [Fix progress](/admin/pipeline) — re-run, merge or remove fixes in a release train
