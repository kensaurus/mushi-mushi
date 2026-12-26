# All checks in one list

Source: https://kensaur.us/mushi-mushi/docs/admin/checks

---
title: All checks in one list
description: All checks in one list shows every automatic check on this app with its state, when it last ran and its open count, failing checks first.
---

# All checks in one list

**Route:** `/checks` (sidebar: **Check › All checks in one list**; formerly Health, and Checks before 2026-12-14)

Is my app OK, and which check is red? Every automatic check Mushi Mushi runs on this app, in one list, failing checks first. The line at the top counts the checks that need you. Click anywhere on a row to open its check.

Each row has a mark, when it last ran and a state. A check that failed or found something says what is wrong. A check that is not set up or has not run says what it covers:

| Mark | State | Meaning |
| --- | --- | --- |
| Red | Failed | The last run failed or could not finish. |
| Amber | N findings | The check ran and found something to fix. |
| Amber | Run too old | The last run passed, but more than a week ago. Run it again to trust it. |
| Green | Pass | A finished run was read and found nothing. Shown with when it last ran. |
| Blue | Watching | It has no single run to pass or fail; it looks at new data as it comes in. |
| Grey | Not run yet, Not set up, Status unavailable | Never a pass. A check that is not set up says so and leads to its setup. |

Passing and watching checks fold into one line at the bottom.

An Upgrade pill means the check needs a higher plan. AI prompts and CI runners are Operator pages: their rows show only to Mushi Mushi operators. The pages of these checks stand under the steps **Check** and **Improve** in the sidebar.

## The checks

### App checks

Is the app itself sound: scheduled tests, user stories, audits, its blueprint, design tokens and content, a first-time user test, plus Mushi Mushi’s own health.

| Check | Route | What it covers |
| --- | --- | --- |
| [Robot tests](/admin/qa-coverage) | `/qa-coverage` | Browser tests of your user stories that run on a schedule and alert when one breaks. |
| [Mushi Mushi health](/admin/health) | `/health` | Is Mushi Mushi itself working: its AI calls and background jobs. Also the views App weight, Database changes and Sudden jumps. |
| [CI runners](/admin/ci) | `/ci` | Where your tests run, how long they wait for a machine, and what slows your fixes down. |
| [Front to back check](/admin/fullstack-audit) | `/fullstack-audit` | An end-to-end audit across the frontend, the API and the database. |
| [What people can do](/admin/inventory) | `/inventory` | The things users can do in your app, found by crawling it, and which ones broke. |
| What it is built from | `/recipe` | What your app is built from, such as its database and hosting, and what changed. |
| Matching colors and sizes | `/design` | The colors, type sizes and spacing of your app, and where the code does not follow them. An edit there opens a draft pull request. |
| [Wrong or weak texts](/admin/content) | `/content` | AI-generated and user-submitted content flagged as wrong or low quality. |
| First visit test | `/first-user-test` | An AI that has never seen your app tries to sign up and use it; where a new user gets stuck and how long it takes. See [Screen repairs](/admin/ux-runs#first-time-user-test). |

### AI quality

How good the AI's triage is: grading, lessons learned and the prompts behind it.

| Check | Route | What it covers |
| --- | --- | --- |
| [Triage grading](/admin/judge) | `/judge` | A second AI grades how well each bug was triaged and flags where it disagrees with the first. |
| [Rules for your agent](/admin/lessons) | `/lessons` | Patterns learned from past bugs and fixes. |
| [AI prompts](/admin/prompt-lab) | `/prompt-lab` | Edit and compare the prompts that turn bug reports into pull requests. |
