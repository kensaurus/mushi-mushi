# How Mushi Mushi works, shown on real screens

Source: https://kensaur.us/mushi-mushi/docs/how-it-works

---
title: How Mushi Mushi works, shown on real screens
description: "Watch a bug go from a user's report to a fix: what you do at each step, what Mushi Mushi does, and the real screens from report button to fix prompt."
---

# How Mushi Mushi works

A user says your app is broken. Mushi Mushi works out why, tells you in plain
English and gives your AI editor instructions for the fix. Here is each step on
real screens.

The console clips use Mushi Mushi's own app, so every bug and pull request in
them is real and public. The free check runs on glot.it, one of my own live
apps. The report-button clip uses a made-up shop, because it shows what *your*
users see.

## The four steps

| Step | What you do | What Mushi Mushi does |
| --- | --- | --- |
| **1. Add the button** | Copy one line from Mushi Mushi and ask Lovable or Bolt to add it. In Cursor (now Grok Build) or Claude Code, it's one command. About 5 minutes. | Gives you the line with your app's details already filled in. |
| **2. A customer reports a problem** | Nothing. | Your customer taps the button and types one sentence, like "the Pay button does nothing". Mushi Mushi adds a picture of their screen, the page they were on and what they tapped. |
| **3. Read what went wrong** | Open the report. It's a short note in plain English. | Works out what probably broke, how serious it is and what that is based on. If ten people report one bug, you see it once. |
| **4. Let your AI fix it** | Copy the fix instructions into Lovable, Bolt, Cursor or Claude Code. Check the change, then publish. | Writes the fix instructions for your AI builder. When you mark the bug fixed, it can let the customer who reported it know. |

Nothing changes in your app until you say yes.

You don't need any other tool for this. If you already use an error tracker
such as Sentry, you can connect it.

## Before you install: check your live app free

[Check your own app](/check). There is no sign-up and nothing to add to your
app. An address is checked at most once every 24 hours; checking it again
sooner shows that report, as in the clip.

## 1. Your user reports a bug

To put the button in your app, paste one prompt into Lovable or Bolt (see
[Lovable or Bolt](/quickstart/lovable-bolt)), or run `npx mushi-mushi` in your
app's folder. See the [Quickstart](/quickstart).

## 2. From the report to a merged fix

This is a real report: the app switcher in Mushi Mushi's own console said
"All apps" on pages that only show one.
[The pull request that fixed it](https://github.com/kensaurus/mushi-mushi/pull/689)
(a proposed code change you read before accepting it) is public.

## What gets easier

| Without it | With Mushi Mushi |
| --- | --- |
| A user writes "it's broken" and you don't know where to start. | Each report comes with the screen, the page and what they tapped, and a diagnosis that says why it broke. |
| You didn't write the code line by line, so the error message means little. | You read in plain English what caused it and how to see it happen yourself. |
| You ask the AI to fix it, and it guesses, because it has no context. | The fix prompt carries the report, the evidence and the files involved. |
| Not everyone who hits a bug tells you. | A report button in the corner takes one sentence. You can also [check your live site free](/check) and connect [deeper checks](/what-it-does) later. |
| Reports are scattered across email, chat, error tools and app reviews. | They land in one list, duplicates merged, ranked by how bad they are and how many people they hit. |
| The person who told you never hears back. | When you mark the bug fixed, the person who reported it can be told. |

More on who feels which pain: [Who it's for](/who-its-for).

## Why it works this way

Mushi Mushi is built on one promise: *never take the user's flow away from
their intent; when it happens, make it visible and recoverable.* So a diagnosis
records what the person was trying to do and, as it rolls out, how much evidence
it rests on instead of an AI's own percentage. The reporter never hears "fixed" before they
confirm it: they hear the fix is in the app and are asked whether it works. [The experience promise](/concepts/experience-promise) explains the
seven promises behind it.

## For developers

The rest of this page is for people who read their own code and run CI (a
service that runs your tests on every change).

### How a bug moves

Agent-written pull requests can pile up. A second AI reads each one next to the
original report and can refuse it, and approved fixes can ship together in one
CI run.

### Connect your AI editor

Pick your editor on the [Connect page](/connect), press the button and approve
the sign-in. Then ask your editor: "Get the latest Mushi Mushi report and fix it."
The [Connect page guide](/admin/connect) covers each editor, and
[MCP](/sdks/mcp) lists what your editor can ask Mushi Mushi for.

### Watch every fix ship

The console shows where each bug stands, from reported to live, and which fixes
wait for your decision. [Fix progress](/admin/pipeline) explains each stage and button.

The console's menu follows a bug in five steps: Catch, Fix, Check, Ship and Improve. A note at the
top of each page says what the page is, when to come and how things stand now.
[Your daily five minutes](/admin) says what to open, and lists every page.

## Where to go next

- [Lovable or Bolt](/quickstart/lovable-bolt): no terminal, about five minutes.
- [Quickstart](/quickstart): install it on your app in a few minutes.
- [Sample diagnosis](/demo/diagnosis): one bug, from report to fix prompt, no sign-up.
- [How a bug moves, step by step](/concepts/closed-loop): the same loop, in detail.
- [The experience promise](/concepts/experience-promise): why each step works the way it does.
