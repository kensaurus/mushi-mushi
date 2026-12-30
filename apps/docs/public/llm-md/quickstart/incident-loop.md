# From a user's bug report to a fix in your editor

Source: https://kensaur.us/mushi-mushi/docs/quickstart/incident-loop

---
title: "From a user's bug report to a fix in your editor"
description: A user reported a bug in your live app. Read the likely cause in plain English and let Cursor or Claude Code fix it, by copy and paste or over MCP.
---

# From a user's report to a fix

A user hit a bug in your live app, and you want your AI to fix it. The bug arrives in your Mushi Mushi list with the likely cause, and you paste its fix prompt into Cursor. If you build with AI, start here.

- Open the bug in the console, press **Copy fix prompt** and paste it into your AI. That is all you need.
- Fixing bugs often? Connect your editor once. Then you ask it for the latest report and copy nothing.
- Your AI makes the change. You read it before it goes live. You need no extra AI key.

No report button in your app yet? Start with the [quickstart](/quickstart).

## The short way: copy the fix prompt

In the console, open **Bugs** and pick the report. Click **Copy fix prompt** (under **Fix it
with your coding agent**). Paste it into Claude Code, Cursor (now Grok Build), Codex or Windsurf.

What the fix prompt contains

One self-contained prompt: the diagnosis, the suggested fix, repro steps, page
and browser, the key console lines, likely files, and what "done" means. No MCP
or editor setup is needed.

**You'll see:** your AI name the cause and change the code. Read the change, then publish it. [After the fix](/quickstart/live-to-confirmed) says how the person who reported it hears about it.

## The connected way: your editor reads the report

MCP is the standard way AI editors connect to outside tools. With it your agent can fetch
the details and close the report itself.

You need:

- Mushi Mushi in your app ([quickstart](/quickstart)).
- At least one report: from the SDK, the one `npx mushi-mushi` sends at the end, or a Sentry alert.
- MCP connected to your editor ([MCP quickstart](/quickstart/mcp)). The agent needs write access to close the report as fixed (it then reads **Live**). Signing in through the hosted MCP (the default for Cursor and Claude Code) gives it; a key with only `mcp:read` does not.

### Pick a report

Ask your agent *"list recent mushi reports"*, or open **Bugs** in the console and copy
the report's ID.

**You'll see:** a report ID, and the report in the console with a plain-English title.

### Pull the fix context

Ask your agent:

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

When you made the fix yourself, publish it and close the bug with **It is fixed: close**, or ask
your agent to mark it fixed. When Mushi Mushi opened the pull request, the bug reads **Merged**
after the merge, then **Live** when Mushi Mushi sees a production deploy with it.

The bug reads **Confirmed** only when something proves the fix works:
the reporter taps "it works", a check passes again, or Sentry stays quiet for 72 hours. See
[After the fix](/quickstart/live-to-confirmed).

## Troubleshooting

## See also

- [MCP server quickstart](/quickstart/mcp)
- [Cursor integration](/integrations/cursor)
- [Evidence, not confidence](/concepts/evidence-not-confidence): how much a diagnosis rests on, before you paste its fix
- [After the fix: is it live, and does it work?](/quickstart/live-to-confirmed)
