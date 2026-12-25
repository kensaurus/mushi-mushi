# What is Mushi Mushi?

Source: https://kensaur.us/mushi-mushi/docs/what-is-mushi-mushi

---
title: What is Mushi Mushi?
description: Mushi Mushi in one screen. What you do, what it does, how long setup takes and what it costs, in plain English, for people who build apps with AI.
---

# What is Mushi Mushi?

Mushi Mushi adds a small "Report a problem" button to your app. When a customer
taps it, Mushi Mushi explains what went wrong in plain English and writes the
fix instructions for your AI builder: Lovable, Bolt, Cursor (now Grok Build) or Claude Code.

It can do more when you want it to. It can show on which pages people get stuck
or leave, and it can check your code for known security holes. The page map only
needs the button you already added. The security check needs your GitHub
repository, and the crawl of your live site needs a Firecrawl key.

I made it for people who build apps with AI and have real users. You don't need
to know how to code.

## How Mushi Mushi works

| Step | What you do | What Mushi Mushi does |
| --- | --- | --- |
| **1. Add the button** | Copy one line from Mushi Mushi and ask Lovable or Bolt to add it. In Cursor or Claude Code, it's one command. About 5 minutes. | Gives you the line with your app's details already filled in. |
| **2. A customer reports a problem** | Nothing. | Your customer taps the button and types one sentence, like "the Pay button does nothing". Mushi Mushi adds a picture of their screen, the page they were on and what they tapped. |
| **3. Read what went wrong** | Open the report. It's a short note in plain English. | Works out what probably broke, how serious it is and what that is based on. If ten people report one bug, you see it once. |
| **4. Let your AI fix it** | Copy the fix instructions into Lovable, Bolt, Cursor or Claude Code. Check the change, then publish. | Writes the fix instructions for your AI builder. When you mark the bug fixed, it can let the customer who reported it know. |

Nothing changes in your app until you say yes.

Your users shouldn't lose what they were trying to do. When it happens, they
should see it and be able to get back. That is the promise behind all of this:
[the experience promise](/concepts/experience-promise).

You don't need any other tool for this. If you already use an error tracker
such as Sentry, you can connect it.

## What it costs

The free plan covers three apps and 300 diagnoses a month, with no card and no AI
key of your own. A diagnosis is one bug explained, and repeat reports of the
same bug count once. Paid plans add more diagnoses, longer history and more
apps. See [pricing](/pricing).

## What about bugs nobody reports?

Not everyone who hits a bug tells you. You can [check your live site free](/check),
with no sign-up. Later you can turn on [deeper checks](/what-it-does); that page
says what each one needs.

## Next

- [See a sample report](/demo/diagnosis): one bug from the customer's words to
  the fix instructions, no sign-up.
- [Set it up in Lovable or Bolt](/quickstart/lovable-bolt): no terminal, about
  five minutes.
- [Who it's for](/who-its-for): which situation sounds like yours.
- Words you don't know? Try the [glossary](/glossary).
