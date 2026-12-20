# Debug apps built with Claude Code

Source: https://kensaur.us/mushi-mushi/docs/use-cases/debug-claude-code-apps

---
title: Debug apps built with Claude Code
description: How to debug an app Claude Code built. With Mushi Mushi, reports arrive as plain-English diagnoses Claude Code reads and fixes over MCP, fix prompt included.
---

# How to debug an app Claude Code built

Claude Code can build a full app in an afternoon — and then a real user finds
the bug the tests didn't. The hard part isn't fixing it; it's *understanding*
it: which user action, which component, which of the hundred files the agent
touched last week.

Mushi Mushi gives Claude Code that understanding. Users report bugs from
inside your app, Mushi Mushi diagnoses each one in plain English against your actual
repo, and Claude Code reads the queue over MCP — so "check what's broken and
fix it" becomes a one-line instruction.

## The loop, end to end

1. **Install the SDK** — `npx mushi-mushi` detects your framework (React,
   Vue, Svelte, mobile, Node) and wires it up.
2. **Register the MCP server** — `npx mushi-mushi setup --ide claude` (see
   the [MCP quickstart](/quickstart/mcp)) adds
   Mushi Mushi's tools to Claude Code: list reports, get fix context, check blast
   radius, dispatch and submit fixes.
3. **A user shakes their phone or clicks the widget** — the report lands with
   a screenshot and Mushi Mushi's read on severity and cause.
4. **Tell Claude Code to work the queue** — it pulls the diagnosis and fix
   context, writes the patch, and can open a draft PR once GitHub is
   connected. Fixes become lessons the agent sees on the next change.

## What makes this different from error monitoring

Error monitors start from what the code threw. Mushi Mushi starts from what the
**user saw**, so it also covers bugs that throw nothing: wrong copy, dead links,
a button that does nothing. A stack trace can't show you those. Some monitors,
Sentry included, have a feedback widget for them too; Mushi Mushi goes on to
write the likely cause and a fix prompt for each report.

## Set it up

```bash
npx mushi-mushi
npx mushi-mushi setup --ide claude
```

Free tier: three apps, 300 diagnoses a month, no card. MIT SDKs, AGPLv3 server,
self-hostable with one command.

**Next:** [MCP server quickstart](/quickstart/mcp) ·
[Incident loop walkthrough](/quickstart/incident-loop) ·
[Compare with Sentry](/use-cases/sentry-alternative)
