# MCP server for bug fixing

Source: https://kensaur.us/mushi-mushi/docs/use-cases/mcp-bug-fixing-server

---
title: MCP server for bug fixing
description: What an MCP bug-fixing server is and how the Mushi Mushi one works. Cursor, Claude Code or Codex read live bug reports, pull fix context, and dispatch fixes.
---

# MCP server for bug fixing

MCP (Model Context Protocol) is how an AI editor uses other tools. With a
**bug-fixing MCP server**, your editor can look up the bugs your users reported.
You don't have to copy error text into the chat.

Mushi Mushi has one. It works in Cursor (now Grok Build), Claude Code, Codex and
other MCP clients. It needs no extra AI key: your editor's own model does the
thinking, and Mushi Mushi gives it the reports.

## What your editor can do with it

- **Find reports.** Ask "what's broken in my app?" and it lists the open bugs with
  their likely causes.
- **Get what it needs for a fix:** the diagnosis, the files involved and similar
  bugs from before.
- **Send a fix back.** It can link the pull request to the report, or start a fix
  that opens a draft pull request once GitHub is connected.
- **Look up past lessons,** so it can avoid a mistake that was already fixed once.

## Setup

One command adds the server to your editor's MCP config:

```bash
npx mushi-mushi setup --ide cursor   # or --ide claude
```

Then ask: *"Check Mushi Mushi for open bugs and fix the worst one."* The
[MCP server quickstart](/quickstart/mcp) lists the tools and settings.

## Hosted or your own

You can use Mushi Mushi Cloud (three apps and 300 diagnoses a month are free) or
[your own server](/self-hosting). The reports come from the report button in your
app. This adds it:

```bash
npx mushi-mushi
```

**Next:** [MCP server quickstart](/quickstart/mcp) ·
[Connect your editor](/connect) ·
[Debug Claude Code apps](/use-cases/debug-claude-code-apps)
