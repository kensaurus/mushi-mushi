# AI code bug fixing: report to merged fix

Source: https://kensaur.us/mushi-mushi/docs/use-cases/ai-code-bug-fixing

---
title: "AI code bug fixing: report to merged fix"
description: AI code bug fixing end to end with Mushi Mushi. User reports become plain-English diagnoses, fix prompts and optional draft PRs, with lessons that stop repeats.
---

# AI code bug fixing: from user report to merged fix

When an AI wrote your code, you can't fall back on remembering how it works.
Someone says a button is broken, and you start from nothing. Your AI editor can
write a fix quickly, but first somebody has to find out **what broke and where**.

Mushi Mushi is the bug button for apps built with AI. It takes what your user
wrote and works out the likely cause, so you or your editor can start on the fix.

## How a report becomes a fix

1. **Someone reports it.** They tap the button on your site, or shake the phone in
   a mobile app, and write a sentence. The page comes with it, and a screenshot
   when you have that turned on.
2. **Mushi Mushi writes a diagnosis.** It says what the person hit, what probably
   caused it and how serious it is. If you connect your GitHub repo, it names the
   files too.
3. **Repeats are grouped.** If several people report the same bug, you see one bug
   with several reports.
4. **You fix it.** Each diagnosis has a fix prompt. Paste it into Cursor (now Grok
   Build) or Claude Code, or let the editor fetch it over MCP. You can also have
   an agent open a draft pull request. Nothing merges unless you say so.
5. **The next change learns from it.** Merged fixes can become lessons in
   `.mushi/lessons.json`, a file your editor can read before it changes the same
   code again.

## What to keep

Keep your error monitor for crashes and your tests for things that worked before.
Mushi Mushi is for the bugs that people notice and your code doesn't.

## Start

```bash
npx mushi-mushi
```

It finds your framework, installs the package, saves your keys and sends a test
report if you want one. Three apps and 300 diagnoses a month are free. You can
also run it on your own server.

**Next:** [Incident loop quickstart](/quickstart/incident-loop) ·
[How the pieces fit](/concepts/architecture) ·
[Debug Cursor-built apps](/use-cases/debug-cursor-apps)
