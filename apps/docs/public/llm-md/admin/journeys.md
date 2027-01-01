# Where people get stuck

Source: https://kensaur.us/mushi-mushi/docs/admin/journeys

---
title: Where people get stuck
description: Map how people move through your app, then fix dead ends, pages people leave, duplicate pages and pages nothing links to, with prompts for your coding agent.
---

# Where people get stuck

**Route:** `/journeys` (sidebar: **Improve › Your people › Where people get stuck**; formerly Journey optimizer; also the **Pages** card on Home. It is optional and shown by default: hide it under **Settings → Display & sidebar → Choose sidebar pages**. The site scan needs your own Firecrawl key)

> **Scenario:** Your AI built the app fast. Now you want to know where people get
> lost: which page they leave from, which two pages say the same thing, and which
> page nobody can find. Then you want the fix in your editor.

Most people who get stuck in an app don't report it. They leave. This page shows you
where that happens, in plain English, and gives each problem a prompt your AI editor can apply.

- With the Mushi Mushi SDK in your app, the map fills in from real visits. Nothing else to set up.
- Press **Scan my site** to add up to 40 public pages and the links between them (needs a Firecrawl key).
- Each problem has **Copy prompt for your coding agent**. Paste it into Cursor (now Grok Build), Claude Code, Lovable or Bolt.

This page builds one map from two sources. Either one is enough on its own.

| Source | What it adds | What you need |
| --- | --- | --- |
| **Real visits** | Where people arrive, the paths they take, where they leave, pages they open by mistake (wrong doors), pages they reload | The Mushi Mushi SDK with session tracking on (`trackSessions`, on by default), or `'on-demand'` with a recording window |
| **Site scan** | Your site map from its own links, pages nothing links to, pages too many clicks deep, duplicate and near-duplicate pages, pages that share a title | A Firecrawl key in **Settings → AI keys** |
| **Live-site watch** (optional) | Broken pages on the map | The watch turned on under **What people can do → Discovery** |

## Record visits only when you need them

Every recorded visit sends a few small requests (start, page views, a heartbeat
every minute while the tab is open, or only while it is in use if you set `analytics.idleTimeoutMs`). If that is too much for every visitor, run
the SDK with `trackSessions: 'on-demand'`:

```ts
Mushi.init({ projectId, apiKey, trackSessions: 'on-demand' })
```

Then nothing is sent until you ask:

- **Record visits on demand** on this page opens a window for 1 hour, 1 day or
  1 week, for 10%, 50% or all visitors. Each device is drawn in or out once
  and stays that way, so no visit is half recorded. **Stop** applies from each
  visitor's next page load (SDK newer than 1.34.1; 1.34.1 and older can take about
  6 minutes). A page that is already open keeps recording until it is closed or
  reloaded.
- **Test in your own browser** copies your address with `?mushi_journeys=1`.
  That tab records whatever the window says; `?mushi_journeys=0` turns it off.

The SDK reads the window from the settings it already loads, so outside a
window it adds no request at all.

**React Native** has the same mode from version 0.29.0 of its SDK:
`<MushiProvider trackSessions="on-demand" …>`. The app asks for its settings
once more when it starts and when it comes back after half an hour, so a window
or a stop applies from then on. There is no test link; to test, open a window
for all visitors.

From version 0.54.0 of the CLI, the setup wizard asks a new app **Count visits?**
A no writes `'on-demand'` into your code, a yes `true`. With `--yes` nobody is asked, and a new app
gets `'on-demand'`. An app that already has a setting keeps it.

## Scan your site

The scan uses [Firecrawl](https://www.firecrawl.dev), a service that reads web
pages for you. Add your own Firecrawl key under **Settings → AI keys** first.

Type your live address (Mushi Mushi fills it in when it knows it) and press **Scan my site**.
The scan reads up to 40 public pages, about 41 Firecrawl credits. Firecrawl reads them on
its side, slow pages included, and the map fills in by itself when it is done, usually within
a few minutes. It uses no AI model and changes nothing on your site. Mushi Mushi keeps
each page's title, its links and a fingerprint of its text, never the text itself, and
keeps the newest 10 scans. One scan runs at a time, at most one every 10 minutes.

## Read the map

- Each card is a page: visits, the share of visits that end there, and its worst problem.
  Its border is red for a fix-first problem and amber for one worth fixing.
- Each page hangs on the page most people came from. The number on the line is how many
  times people took it, and a thicker line means more people.
- With a scan, a **dashed** line means people moved without a link on the page (menu,
  back button or search).
- Pick a page to see every way in and out, the links nobody used, and only its problems.
  Pick 7, 30 or 90 days at the top of the map.
- The map shows the busiest 14 pages. The others are listed under it.

The map draws people's ways once 30 page changes are recorded. Until then the page lists
**Where visits start**: the first page of each visit.

**Ways between pages: not measured yet** means that most longer visits (5 minutes or more)
show only their first page. Pages per visit and leaving after one page are then not measured
either. Once 10 newer longer visits hold their pages, the page says **Counted since** with the
day, and pages per visit, the map and the paths leave out the visits before it. The number of
visits still covers the whole period. With fewer than 10 longer visits in 90 days the page says
that it cannot tell yet.

A React Native app says itself which screen is open. If it does not, the page says so: call
`setScreen()` on every screen change ([how to wire it](/sdks/react-native#wiring-screen-tracking)).

## What it finds

| Finding | Means | Usual fix |
| --- | --- | --- |
| Broken page | The live-site watch found the page failing | Fix the page, then the links to it |
| Dead end | Most visits end here and the page links nowhere but the menu | Add one clear next step |
| Visits end here | Most visits that reach the page end on it | Make the main action easy to see; check the page answers what people came for |
| Wrong door | People open a page, come back within seconds and pick a different one | Make the way to the page they wanted easier to see, and say on the link what the first page holds |
| Reloaded | People open the same page again right away | Check for slow loading or a form that seems not to save |
| Duplicate pages | Two or more pages share most of their text | Merge and redirect, or make each page about one thing |
| Same page, two addresses | `/About` and `/about`, `/pricing.html` and `/pricing` | Pick one address and redirect the others |
| Same title | Pages share a title | Give each page its own title |
| Nothing links here | No scanned page links to it | Link to it where people look, or remove it |
| Too deep | 4 or more clicks from the start page | Link to it from the start page or menu |
| Never opened | Scanned pages no visit opened | Link to them, or remove them |

Thank-you, success, logout and 404 pages are never flagged for people leaving: leaving is
the point there.

## Hand it to your coding agent

Every finding has **Copy prompt for your coding agent**: a self-contained instruction
naming the pages, what is wrong and what to change. Paste it into Cursor, Claude Code,
Lovable or Bolt. **Copy all as one prompt** gives the agent the whole list, worst first.

The **Journey score** starts at 100 and drops for each finding: a fix-first one costs
the most. Use it to see a change land, not as a grade.

## Related

- [First visit test](/admin/ux-runs): an AI tries one goal as a new user and shows where it got stuck.
- [What people can do](/admin/inventory): the crawl that drafts what users can do in your app.
- Home → **Pages**: the busiest pages at a glance, with a link here.
