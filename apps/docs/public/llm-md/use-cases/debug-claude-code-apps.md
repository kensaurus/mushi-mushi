# Debug apps built with Claude Code

Source: https://kensaur.us/mushi-mushi/docs/use-cases/debug-claude-code-apps

---
title: Debug apps built with Claude Code
description: How to debug an app Claude Code built. With Mushi Mushi, reports arrive as plain-English diagnoses Claude Code reads and fixes over MCP, fix prompt included.
---

# How to debug an app Claude Code built

Claude Code wrote most of your app. Then a user finds a bug that the tests
missed. Fixing it is often the short part. First you have to find out what the
person did and which of all those files is wrong.

With Mushi Mushi, people report the bug from inside your app. It writes down the
likely cause, and Claude Code can read that over MCP. Then you can ask it:
"check what's broken and fix it."

## How it goes

1. **Add the button.** Run `npx mushi-mushi` in your app's folder. It finds your
   framework, installs the package and shows you the code to add.
2. **Connect Claude Code.** Run `npx mushi-mushi setup --ide claude`. Claude Code
   can then list reports and get the cause and the fix prompt. The
   [MCP quickstart](/quickstart/mcp) has the details.
3. **A user reports something.** You get what they wrote, the page, and Mushi
   Mushi's view of the cause and how serious it is.
4. **Ask Claude Code to fix it.** It reads the diagnosis and changes the code. Read
   the change before you publish it.

## How this differs from error monitoring

An error monitor starts from what the code threw. Mushi Mushi starts from what the
**user saw**, so it also covers bugs that throw nothing: wrong copy, dead links,
a button that does nothing. A stack trace can't show you those. Some monitors,
Sentry included, have a feedback widget for them too; Mushi Mushi goes on to
write the likely cause and a fix prompt for each report.

## Set it up

```bash
npx mushi-mushi
npx mushi-mushi setup --ide claude
```

Three apps and 300 diagnoses a month are free, with no card. The SDKs are MIT, the
server is AGPLv3, and you can [run it yourself](/self-hosting).

**Next:** [MCP server quickstart](/quickstart/mcp) ·
[Incident loop walkthrough](/quickstart/incident-loop) ·
[Compare with Sentry](/use-cases/sentry-alternative)
