# Mushi Mushi: the bug button for apps built with AI

Source: https://kensaur.us/mushi-mushi/docs

---
title: "Mushi Mushi: the bug button for apps built with AI"
description: "The bug button for apps built with AI. A user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor. Open source."
---

[日本語](/ja)

The bug button for apps built with AI.</>}
  lead={LANDING_HERO.lead}
/>

## This is what a diagnosis looks like

Words you will see on this page

- **Diagnosis**: what Mushi Mushi writes about one bug. It says how serious the bug is, the likely cause and a suggested fix.
- **Fix prompt**: the diagnosis plus the evidence, written as instructions you paste into your AI builder (Lovable, Bolt, Cursor (now Grok Build) or Claude Code).
- **Script tag** or **SDK**: the small piece of code you add to your app. It shows the report button and sends reports to Mushi Mushi.
- **Sentry**: a popular service that records errors when code crashes. You don't need it.
- **Pull request (PR)**: a proposed change to your code that you can read before you accept it.
- **MCP**: the standard way AI code editors such as Cursor and Claude Code connect to outside tools. It is how your editor reads Mushi Mushi's reports.
- **`npx mushi-mushi`**: the one command that adds Mushi Mushi to your app. You type it in your app's folder, or ask your AI editor to.
- **Journey map**: a picture of how people move through your app, and where they get stuck or leave.

More words, in plain English: [the glossary](/glossary).

## Will my customers actually report bugs?

Some will, because it takes one tap. But don't count on it. On my own apps, only a small share of the bugs came from people: [here are the numbers](/proof). You can [check your live site free](/check?src=landing-customers), with no sign-up, and turn on the [deeper checks](/what-it-does) later.

## See it work, on a real bug

## What it takes

- **You don't need Sentry, a logging service or an AI key.** Mushi Mushi uses its own AI.
- **It's free to start.** Three apps and 300 diagnoses a month, no card. If ten people report the same bug, it counts once.
- **Your AI writes the fix, and you decide.** Cursor, Claude Code or Lovable gets the prompt from Mushi Mushi. Nothing goes live until you say so. If an agent opens the fix as a pull request, a second AI can read it next to the original report and stop it. [Here is one it stopped](https://github.com/kensaurus/mushi-mushi/pull/864).

## Why I built it

I build apps with Cursor and Claude Code, mostly on my own, and people use them. When one broke, I often didn't know where to start. I hadn't written the code line by line.

So I built Mushi Mushi, and I run it on 9 of my own apps. You can see [what it found and fixed there](/proof), counted live.

## What this is (and is not)

Mushi Mushi is the open-source bug button for apps built with AI: a user taps it; you get the cause in plain English with the file and line, and a fix prompt in your editor.

**Who it is for.** {LANDING_WHAT_THIS_IS.who} {LANDING_WHAT_THIS_IS.boundary}

**Where it stands.** It's live, and free to try. The packages are on npm and the source is public. One developer in Japan makes it: me, Kenji Sakuramoto ([kensaur.us](https://kensaur.us), [X](https://x.com/sakuramotokenji), [GitHub](https://github.com/kensaurus)). My company is Kensaurus 合同会社. On [the page with the numbers](/proof), bugs my own checks found are counted apart from bugs people reported. The native iOS, Android and Flutter libraries are still previews.

More: [How it works, on video](/how-it-works) · [Who it’s for](/who-its-for) · [What else it does](/what-it-does) · [How a bug moves, step by step](/concepts/closed-loop) ·
[Sentry, Linear, Slack and other tools](/plugins) ·
[Compared with Sentry](/compare/sentry-vs-mushi) ·
[More ways to install](/quickstart) ·
[A tour of the console](/admin) ·
[Self-host](/self-hosting)
