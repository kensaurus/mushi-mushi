# Incident loop: from bug report to fix prompt

Source: https://kensaur.us/mushi-mushi/docs/quickstart/incident-loop

---
title: "Incident loop: from bug report to fix prompt"
description: Run npx mushi-mushi, ship, and let Mushi Mushi turn your first user-reported bug into a plain-English diagnosis and a paste-ready fix for Cursor or Claude Code.
---

# Incident loop

A user hit a bug in your live app, and you want your AI to fix it. The bug arrives in your Mushi Mushi list with the likely cause, and you paste its fix prompt into Cursor. If you build with AI, start here.

- A user reports a bug in your live app, and Mushi Mushi works out what probably broke.
- Your editor reads that over MCP, with instructions for the fix.
- Your AI makes the change. You read it before it goes live. You need no extra AI key.

## No MCP? Copy the fix prompt

Open the report in the console and click **Copy fix prompt** (under **Fix it
with your coding agent**). Paste it into Claude Code, Cursor (now Grok Build), Codex or Windsurf.

What the fix prompt contains

One self-contained prompt: the diagnosis, the suggested fix, repro steps, page
and browser, the key console lines, likely files, and what "done" means. No MCP
or editor setup is needed. The steps below are the MCP route, which lets the
agent fetch the details and close the report itself.

## Before you start

- A Mushi Mushi project and API key ([credentials](/concepts/credentials)).
- At least one report: from the SDK, the one `npx mushi-mushi` sends at the end, or a Sentry alert.
- MCP connected to your editor ([MCP quickstart](/quickstart/mcp)). The agent needs write access to close the report as fixed (it then reads **Live**). Signing in through the hosted MCP (the default for Cursor and Claude Code) gives it; a key with only `mcp:read` does not.

## The loop

### Capture or pick a report

New project:

```bash
npx mushi-mushi
```

The wizard writes `.env.local` and offers to run `mushi connect`: say yes to wire
Cursor's MCP config and wait for the first heartbeat from your app. From
version 0.54.0 of the CLI it then asks what is wrong in your app and sends your
answer as a report.

Existing report: open **Bugs** in the console and copy its ID, or ask the agent *"list recent mushi reports"*.

**You'll see:** a report ID, and the report in the console with a plain-English title.

### Pull the fix context

In Cursor, ask:

> Use Mushi Mushi MCP: call `get_fix_context` for report `<uuid>` and summarize the root cause in plain English.

`get_fix_context` returns the classification, repro steps, blast radius and a
**`fixPrompt`**: a paste-ready fix brief built on the server. For most bugs you
can paste `fixPrompt` straight into Cursor and skip to the last step.

**You'll see:** the root cause in plain English, and a `fixPrompt` you can paste.

### Get a deeper fix plan (optional)

Run the MCP prompt **`summarize_report_for_fix`** with the same report ID, or ask:

> Run the Mushi Mushi prompt `summarize_report_for_fix` for report `<uuid>`. Give me a paste-ready Cursor prompt to fix it.

It combines `get_fix_context`, `get_blast_radius` and `get_similar_bugs` into one plan.

### Paste and ship

Paste the agent's output into a Cursor chat (or keep going in the same thread)
and ask it to implement the fix. When GitHub is connected and **Automatic
fixes** is on (console → **Integrations**), `dispatch_fix` can open a draft PR
instead.

**You'll see:** the code change in your editor, ready to review and commit.

### Watch it go Live, then Confirmed

Once the fix is merged, the bug reads **Merged**, then **Live** when Mushi Mushi sees a
production deploy with it. It reads **Confirmed** only when something proves the fix works:
the reporter taps "it works", a check passes again, or Sentry stays quiet for 72 hours. See
[After the fix: Live, then Confirmed](/quickstart/live-to-confirmed).

## Troubleshooting

## See also

- [MCP server quickstart](/quickstart/mcp)
- [Cursor integration](/integrations/cursor)
- [Fix orchestrator](/concepts/fix-orchestrator): optional draft PR dispatch
- [Evidence, not confidence](/concepts/evidence-not-confidence): how much a diagnosis rests on, before you paste its fix
- [After the fix: Live, then Confirmed](/quickstart/live-to-confirmed)
