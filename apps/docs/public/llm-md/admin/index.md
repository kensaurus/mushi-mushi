# index

Source: https://kensaur.us/mushi-mushi/docs/admin

---
description: Guide to the Mushi Mushi admin console. The five steps of its menu, the note on every page, what a button tells you, and links to every page.
---

# Mushi Mushi admin console

The console shows what your users reported, what broke and what is fixed.

## See it

The report button on a real app (glot.it), and the Fixes page of the Mushi Mushi console. Click a picture to open the live page.

## Day-to-day

- [Bugs](/admin/reports): every bug report, sorted and searchable
- [Fixes](/admin/fixes): draft pull requests and their checks
- [Changes to read](/admin/sign-offs): what an agent changed, to read before you trust it

## The five steps

The console follows a bug from start to finish in five steps. **Catch** shows what is wrong, and
**Fix** gets it repaired. **Check** is where you read and test what changed, and **Ship** shows it
live. **Improve** is for making the app better when nothing is on fire.

## The menu

A strip across the top of every page lists Home and the five steps, each with what it gets you. On
Home the strip is drawn in full, with a line that joins the steps and what waits in each one. A step
shows a count only when it was counted. The menu beside the page lists only the pages of the place you
are in, each with a short sentence. On a phone there is no strip: the menu lists the same places. Focus
mode hides the strip.

| Place | What it holds |
|---|---|
| Home | [Home](/admin/dashboard), [All apps](/admin/portfolio) |
| Catch | [Bugs](/admin/reports), [Same bug, many reports](/admin/graph), **Trouble nobody reported** (`/signals`), [Report by voice](/admin/voice). **People who report**: [Answers to reporters](/admin/notifications), [Thank-you points](/admin/rewards), [Spam](/admin/anti-gaming) |
| Fix | [Fixes](/admin/fixes), [Rules for your agent](/admin/lessons), [Code map](/admin/explore), and for operators [Fresh docs for a fix](/admin/research), [Screen repairs](/admin/ux-runs) and [Draft and review rounds](/admin/iterate) |
| Check | [Changes to read](/admin/sign-offs), [Is it safe to ship?](/admin/security), [Robot tests](/admin/qa-coverage), [What people can do](/admin/inventory), [All checks in one list](/admin/checks), [What it is built from](/admin/recipe), and for operators [Front to back check](/admin/fullstack-audit) |
| Ship | [What went live](/admin/releases), [Alarms](/admin/ops) |
| Improve | **Your screens**: [Screen scores](/admin/screens), [Experience goals](/admin/promises), [Wrong or weak texts](/admin/content), and for operators [Matching colors and sizes](/admin/design). **Your people**: [First visit test](/admin/ux-runs#first-time-user-test), **Test people** (`/personas`), [Where people get stuck](/admin/journeys). **Your code**: [Wasted check time](/admin/upkeep#checks-that-waste-time), [Code clean-up](/admin/upkeep), [App weight](/admin/code-health), [Database changes](/admin/drift), [Sudden jumps](/admin/anomalies) |
| Settings | **Set up & connect**: Set up, Connect, Integrations, Editor agents. **Account**: Settings, Team, Manage apps, Spend credits |

A note at the top of each page says what the page is, when to come and how things stand now.
On Home, Fixes and All apps it starts with the first thing to do, and has the button for it.
**Hide** puts it away for that page, and **Explain this page** brings it back.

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
