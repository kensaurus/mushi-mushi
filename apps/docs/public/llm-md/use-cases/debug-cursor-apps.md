# Debug apps built with Cursor

Source: https://kensaur.us/mushi-mushi/docs/use-cases/debug-cursor-apps

---
title: Debug apps built with Cursor
description: How to debug an app Cursor wrote for you. With Mushi Mushi, user bug reports become plain-English diagnoses and fix prompts your Cursor agent applies over MCP.
---

# How to debug an app Cursor wrote for you

You made an app with Cursor (now Grok Build). A user says "the save button
doesn't work." You didn't write that code by hand, so you don't know where to
look, and the message doesn't tell you.

With Mushi Mushi, people report the bug from inside your app. You get the likely
cause in plain English and a fix prompt. Cursor can fetch both over MCP, so you
don't have to copy anything.

## How it goes

1. **Add the button.** Run `npx mushi-mushi` in your app's folder. It finds your
   framework, installs the package and shows you the code to add.
2. **Connect Cursor.** Run `npx mushi-mushi setup --ide cursor`. Cursor can then
   list reports and get the fix prompt for each one.
3. **A user hits a bug.** The report arrives with their own words, the page and
   the diagnosis. If more people report the same bug, it stays one bug in your
   list.
4. **Ask Cursor "what's broken in my app?"** It reads the reports and suggests a
   change. You look at it and decide.

## Why not paste the message into the chat?

You can. But "it's broken" doesn't say which page, what the person did or what the
console showed. A report has those things, and the diagnosis is made with your
code when your GitHub repo is connected. Cursor then has something to work with.

## Set it up

```bash
npx mushi-mushi
npx mushi-mushi setup --ide cursor
```

Three apps and 300 diagnoses a month are free, with no card. It is open source, and
you can [run it yourself](/self-hosting).

**Next:** [Cursor integration guide](/integrations/cursor) ·
[MCP server quickstart](/quickstart/mcp) ·
[Incident loop walkthrough](/quickstart/incident-loop)
