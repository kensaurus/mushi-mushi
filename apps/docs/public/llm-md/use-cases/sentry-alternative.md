# Sentry alternative for AI-built apps

Source: https://kensaur.us/mushi-mushi/docs/use-cases/sentry-alternative

---
title: Sentry alternative for AI-built apps
description: Mushi Mushi, an open-source Sentry alternative for AI-built apps. Plain-English diagnoses and ready fixes, not raw stack traces. Works with or without Sentry.
---

# An open-source Sentry alternative built for AI-written code

Sentry is built around what the code threw, with a User Feedback widget and
replay alongside. Mushi Mushi starts from what the user reported, ingests Sentry's
errors too, explains each one in plain English, and hands your agent a fix
prompt to start from. You can use it with or without Sentry.

If Cursor (now Grok Build), Claude Code or another AI wrote most of your app, a
stack trace is hard to read, because you don't know the code it points at. Mushi
Mushi tells you in words what probably went wrong.

It is open source: the SDKs are MIT and the server is AGPLv3.

## Instead of Sentry, or next to it

Use Mushi Mushi **instead of** Sentry if you mostly care about what people run
into: a broken button, a page that goes nowhere, a screen nobody understands. The
SDK also picks up errors your code throws.

Use it **next to** Sentry if you want to keep Sentry's crash reports, performance
tracing and release health. Point a Sentry issue-alert webhook at Mushi Mushi, and
those errors land in the same list with a diagnosis. Once you add a Sentry auth token under
**Integrations → Sentry** (every plan, Free included), the fix also resolves
the Sentry issue when it merges ([3-step setup](/plugins/sentry)).

## Side by side

  

## What "diagnosis" means here

When a report comes in, Mushi Mushi reads what the person wrote, the screenshot if
there is one, and your code if you connected GitHub. Then it writes what probably
broke and why, the way you'd explain it to someone, and a fix prompt. If several
people report the same bug, you see it once.

## Try it on your app

One command finds your framework, installs the SDK and saves your keys:

```bash
npx mushi-mushi
```

Three apps and 300 diagnoses a month are free, with no card. If you'd rather keep
everything on your own server, you can [host it yourself](/self-hosting).

**Next:** [Run the incident-loop quickstart](/quickstart/incident-loop) or
[connect your editor over MCP](/quickstart/mcp).
