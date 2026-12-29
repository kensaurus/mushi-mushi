# Triage grading

Source: https://kensaur.us/mushi-mushi/docs/admin/judge

---
title: Triage grading
description: The Triage grading page in the Mushi Mushi console shows how often a second AI agrees with each diagnosis, week by week, and the worst recent disagreements.
robots:
  index: false
  follow: true
---

# Triage grading

**Route:** `/judge` (sidebar: **Operator › Triage grading**, operators only; formerly Judge)

A second AI grades each diagnosis Mushi Mushi makes: was the category right, the
severity, the part of the app, and were the steps to reproduce usable. This page shows
how often it agrees, so you can tell whether to trust a diagnosis before you merge its fix.

**First on the page:** one line that says how many diagnoses the grader disagreed with
**in the last 14 days** ("7 of 12 diagnoses in the last 14 days disagreed with the grader")
and a **Review 7** button. An older server without the window says "so far", all time.
Beside it: **Agreed** as a bar against the 80% target, the disagreements still to review,
and the reports ready to grade. These numbers count every graded report (your users', your
team's and checks'), and **Agreed · Everyone** says so. The time beside them is when the
grader **last graded** this app, not when you opened the page. When that was more than half
the 14-day window ago, the line says the numbers are stale, with the date and why: no new
diagnosed report came in, or reports are waiting for the grader.

The count to review, the page's badge and the Triage grading card on Checks count only
disagreements that ask a person, in the last 14 days: a wrong category, an overconfident
diagnosis, noise, or a severity off by 2 or more steps (low against high). Nits (a vague
repro, a wrong or missing component, a severity one step off) stay in the weekly grade only.

Under it, **How often the grader agrees** draws one bar per graded week against a
dashed 80% target line, with its share, how many were graded and the week under it. Green
means surely over the target, red surely under it, grey too few grades to tell. Weeks
without grades are a gap marked **no grades**. **Worst
disagreements, last 14 days** lists the 3 lowest-graded disagreements as review rows.

### Reviewing a disagreement

**Review N** opens **Grades** filtered to the last 14 days of disagreements, rows still to review first, one compact row each: the report,
its grade as a bar, the grader's reason in one line, and the decision:

- **Accept grader's view** applies the grader's correction to the report (category,
  severity or area; only values the report accepts are offered).
- **Keep diagnosis** keeps the report as it is and adds a team note.

Both confirm the report's category as a person, so the row turns into **✓ Reviewed** and
leaves the count. Confirming a category also lets a reporter's feature request go to
auto-fix. A row with no correction to offer, a report filed under a reporter's own category
(feature, question, feedback), or a server older than this page, shows
**Open report** instead. Viewers can read the rows but not decide.

`GET /v1/admin/judge/stats` returns `recentWindowDays`, `recentEvaluations`,
`recentDisagreements`, `recentToReview` and `agreementWeeks`; each row of
`GET /v1/admin/judge/evaluations` carries `grader_patch` and `reviewed`.

---

## Promise health

On the **Overview** tab, **Promise health** checks Mushi Mushi against its own
[experience promise](/concepts/experience-promise). It is a list of the seven promises
(N1 Intent first to N7 Join what was felt with what was seen), what needs you first. Each
says in one line what it means, its status and its most telling number. Pick one to see all
of its numbers beside it, or under it on a phone. Numbers with no value stand together under
the reason they share. Examples: "Reports with a
breakdown", "Reporters told "fixed" before the fix was live", "High-risk fixes merged with
nobody reading the diff" or "Shipped past a hold, unsigned (held only)".

- A number shows its value over its own window: 7 days for reports, 14 days for grades
  (the same as this page's header), 30 days for repairs and closes.
- Every number says whose rows it counts: **Your users** or **Everyone**. With the switch on
  Your users, a number counted from reports counts only your users' reports, while the
  grader's diagnosis agreement and the numbers about fixes still say Everyone.
- Numbers are counted when you open the page. The grader's numbers also say when it last
  graded ("last graded 10 Dec"), and the nightly ones when they last ran. A number whose job
  last ran more than half its window ago is stale and says so. A nightly job that stopped reads
  **Needs you**. An old grade does only when it missed its target: with no new reports there is
  nothing to grade.
- A number with no value always says why, for example "Not measured: no graded reports from
  your users in 14 days" or "Not measured: needs a signed-in Screens check".
- A measured zero is a value. If 40 reports came in and none says what the person was trying
  to do, that number reads 0% and **Needs you**, not Not checked.
- A number that misses its bar reads **Needs you**. One that meets it reads **OK** only if
  it was measured in the last 7 days.
- A number nothing computes yet says **Planned**. It stays on the list but never counts for
  or against its promise. A computed number whose window had nothing to measure reads
  **Not checked**, so an empty week never looks like a good one.
- A promise reads **Needs you** when any of its computed numbers does, and **OK** when every
  computed number is OK, for example "OK · 1 planned". When some are OK and the rest have no
  value yet, it reads **Not checked**, and "1 of 2 checked" beside it says how many were.
- Most breakdowns start as a first read: Mushi Mushi's quick sort of a report, which nobody
  has checked yet. Each count of a kind of breakdown, the share of reports with a breakdown
  and the grader's breakdown agreement say how many were first reads and how many were
  checked ("first read 5 · checked 1"). A count made only of first reads reads
  **Not checked**, with its numbers still shown.

Among the numbers: "Diagnoses the grader agreed with" (this page's header agreement, target
80%), "User reports closed without a fix and without telling the reporter" (30 days, target
none), "Shipped past a hold, unsigned (held only)" (a fix the AI review held that shipped
inside a batch pull request with no person deciding; 30 days, out of every fix shipped, target
none) and "Slowest response to a tap, in reports" (the 95th percentile of the INP the SDK
attached to reports; a sample of moments someone reported, so it has no target).

When the grader agrees with fewer than 80% of at least 10 diagnoses in 14 days, Home's
**Needs you** says so and links here.

`GET /v1/admin/projects/:id/promise-health` returns the same rows (console session of a
project member).

---

## Tabs

The page has four tabs: **Overview**, **Trend**, **Grades** and **Prompts**.

- **Trend**: **Score trend (12w)** with a bar per dimension (**Accuracy**, **Severity**,
  **Component**, **Repro**), a **Score distribution**, and a **Weekly history** table
  with the week, each dimension and the number of evaluations.
- **Grades**: **Recent evaluations**, one row per graded report with the model, the
  prompt version, each dimension and whether the grader **Agreed**. Tick
  **Disagreements only** to see the misses.
- **Prompts**: the **Prompt leaderboard** with stage, version, status (`active` or
  `candidate`), score, evaluations and traffic share. Click a row to filter Recent
  evaluations to that version.

**Run judge now** grades recent classified reports straight away. It spends AI budget.
Otherwise the judge runs nightly.

---

## Prompt promotion

You edit and A/B test prompts in [AI prompts](/admin/prompt-lab). Nothing is promoted
on its own. When a version under test has at least 30 evaluations and its mean score is
more than 5% above the active prompt's, the nightly judge run files a suggestion. An
owner or admin runs its golden-set check and approves the switch; the approval goes in
the audit log. The judge never grades its own prompts.

---

## Drift alerts

When this week's mean score is more than 10% below last week's, the nightly judge run
records a drift alert and, if the project has a Slack webhook set, posts it to Slack.
It also checks each prompt version and model on its own: the **Prompts** tab shows
**Grades by prompt version, week by week**, and a version whose grade fell more than
10% from the week before gets its own alert.
The **Week change** figure at the top shows the same comparison.

---

## See also

- [Concepts → Judge & self-improvement](/concepts/judge-loop) — how the nightly judge, A/B testing, fine-tune export, and drift detection work together.
- [AI prompts](/admin/prompt-lab) — edit and A/B test the prompts this page grades.
