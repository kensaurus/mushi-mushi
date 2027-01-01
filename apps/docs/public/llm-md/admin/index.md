# Your daily five minutes in the console

Source: https://kensaur.us/mushi-mushi/docs/admin

---
title: "Your daily five minutes in the console"
description: What to open in the Mushi Mushi console every day, what each page wants from you and what can wait. Then the whole menu, page by page.
---

# Your daily five minutes in the console

The console is the website where your bug reports arrive. This is what to look at each day, and what to leave alone.

- Open **Home** and read the first line. It says the one thing to do first.
- "Nothing needs you right now." and no red light? You are done for today.
- Otherwise press the button under that line. The rest of the menu can wait.

## Every day

### Open Home and read the first line (30 seconds)

[Home](/admin/dashboard) starts with a picture of your bugs and one sentence, for example
"1 critical bug is open." Under it stands one dark button. That is your first job.

Then look at the four lights: **Site up**, **Errors today**, **SDK sending** (is your app still
in contact with Mushi Mushi?) and **CI on main** (do your automatic code checks pass?).
Red means something is wrong, amber is worth a look. Grey is not a fault: that part is
not connected, and its button connects it.

### Do what it asks (3 minutes)

Press the button. It opens the page where you do it. Some examples:

| It says | It wants | You do |
| --- | --- | --- |
| A critical bug is open | Somebody to start on it | Open the bug, read the cause, press **Copy fix prompt** and paste it into your AI editor |
| Bugs need you | A decision | Open [Fixes](/admin/fixes) and take the first row under **Needs you** |
| Your live site has broken pages | You to look at them | Press **See pages** |
| Your app stopped checking in | Your live app to have the report button again | Check the two Mushi Mushi settings at [your host](/quickstart#add-your-keys-where-your-site-is-hosted), then publish again |
| A request waits for your OK | A yes or a no | Open [Waiting for your OK](/admin/approvals) |

On **Fixes**, the first words of a row under **Needs you** say what it wants:

| The row says | You do |
| --- | --- |
| **Ready to review** | An agent wrote a fix. Open its pull request (the proposed change on GitHub), read it, and merge it if it is right |
| **Question** | The agent asked you something. Press **Answer and retry**, type your answer, then press **Retry with my answer** |
| **Fix failed** | Read why in the same row, then press its button, often **Try again** |
| **Agent stopped** | It gave up without a question. Press **Retry**, and add what you know if it helps |
| **Maybe fixed** | Check your app. If the bug is gone, press **It is fixed: close** |
| **No code bug** | If you agree, press **Not a code bug** |
| **Serious bug** or **Fix closed** | Nobody is working on it. Open the bug and copy its fix prompt, or close it |

Any other words? Read the sentence in the row. It says what to decide.

### Go down the list (1 minute)

Back on Home, **Then these** lists what else waits, the most costly first. Take the next one, or
leave it for tomorrow. Was the first one a big change to read? Then that was enough for today.

## Only sometimes

| When | Open | Why |
| --- | --- | --- |
| Before you publish a release | **Check**, then [Is it safe to ship?](/admin/security) | What blocks the release |
| After you publish | **Ship**, then [What went live](/admin/releases) | Whether your fix reached your users |
| A fix went live before anybody decided about it | **Check**, then [Changes to read](/admin/sign-offs) | Which one to read first |
| You tried a fix that is live | The bug, or its row on [Fixes](/admin/fixes) | Press **It works now** or **It came back**, so the bug is confirmed or opens again |
| You have more than one app | [All apps](/admin/portfolio) | Which app needs you first |

## What can wait

Everything under **Improve**, all week if you like. Those pages make the app better when nothing is broken.
You can also hide pages you never use: **Settings → Display & sidebar → Choose sidebar pages**.

## The five steps

The console follows a bug from start to finish in five steps. **Catch** shows what is wrong, and
**Fix** gets it repaired. **Check** is where you read and test what changed, and **Ship** shows it
live. **Improve** is for making the app better when nothing is on fire.

## The menu

The menu beside the page lists Home, All apps, the five steps and Settings. The step you are in is open
and lists its pages. A closed step names its pages in small print, those that need you first, with a
count only when it was counted. On a phone the same menu opens from the button at the top. Focus mode
hides it.

| Place | What it holds |
|---|---|
| Home | [Home](/admin/dashboard), [All apps](/admin/portfolio) |
| Catch | [Bugs](/admin/reports), [Same bug, many reports](/admin/graph), **Trouble nobody reported** (`/signals`), [Report by voice](/admin/voice). **People who report**: [Answers to reporters](/admin/notifications), [Thank-you points](/admin/rewards), [Spam](/admin/anti-gaming) |
| Fix | [Fixes](/admin/fixes), [Rules for your agent](/admin/lessons), [Code map](/admin/explore), and for operators [Fresh docs for a fix](/admin/research), [Screen repairs](/admin/ux-runs) and [Draft and review rounds](/admin/iterate) |
| Check | [Changes to read](/admin/sign-offs), [Is it safe to ship?](/admin/security), [Robot tests](/admin/qa-coverage), [What people can do](/admin/inventory), [All checks in one list](/admin/checks), [What it is built from](/admin/recipe), and for operators [Front to back check](/admin/fullstack-audit) |
| Ship | [What went live](/admin/releases), [Alarms](/admin/ops) |
| Improve | **Your screens**: [Screen scores](/admin/screens), [Experience goals](/admin/promises), [Wrong or weak texts](/admin/content), and for operators [Matching colors and sizes](/admin/design). **Your people**: [First visit test](/admin/ux-runs#first-time-user-test), [Test people](/admin/personas), [Where people get stuck](/admin/journeys). **Your code**: [Wasted check time](/admin/upkeep#checks-that-waste-time), [Code clean-up](/admin/upkeep), [App weight](/admin/code-health), [Database changes](/admin/drift), [Sudden jumps](/admin/anomalies) |
| Settings | **Set up & connect**: Set up, Connect, Integrations, Editor agents. **Account**: Settings, Team, Manage apps, Spend credits |

**What does this page want from me?** Home, Fixes and All apps start with a picture, the first thing
to do and its button. The other pages start with a note: what the page is for, **Come here when**,
and often **Right now**, which says how things stand. **Hide** puts the note away for that page, and
**Explain this page** brings it back. On a phone the same words are in the menu.

Some pages are optional: Alarms; Same bug, many reports; Report by voice; Answers to reporters; Thank-you
points; Spam; Code map; Fresh docs for a fix; Screen repairs; Draft and review rounds; and Where people get
stuck. Under **Settings → Display & sidebar → Choose sidebar pages**, a switch shows or hides each one in its
own step. All are shown by default except Report by voice and Draft and review rounds. A hidden page still
opens from ⌘K and by link.

Mushi Mushi operators also get an **Operator** section: Mushi Mushi health, Processing jobs, CI runners,
Providers & AI routes, Triage grading, AI prompts, Agent skills, SQL query, and All users (super-admins
only). ⌘K groups its results by the same places, and it still finds a page by its old name.

## What a button tells you

Some buttons start a job that the server finishes later, such as a check or a scan. Such a button
answers in the same place. First it says that the job runs. Then it says how the job ended, in the
server's words. If no result comes within a set time, it says that no answer came and where to look.
It never says that a job failed when nobody reported that.

## Deeper surfaces

[Agent skills](/admin/skill-pipelines) ·
[Thank-you points](/admin/rewards) ·
[Same bug, many reports](/admin/graph) ·
[Triage grading](/admin/judge) ·
[Weekly insights](/admin/intelligence) ·
[Fine-tuning](/admin/fine-tuning) ·
[Real-time collaboration](/admin/realtime) ·
[Editor agents (MCP)](/admin/mcp) ·
[Connect](/admin/connect)

## See it

The report button on a real app (glot.it), and the Fixes page of the Mushi Mushi console. Click a picture to open the live page.

The picture of Fixes is older than the menu: the five steps now stand in the menu at the side, not on top.
