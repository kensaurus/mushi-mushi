# Judge & self-improvement

Source: https://kensaur.us/mushi-mushi/docs/concepts/judge-loop

---
title: Judge & self-improvement
description: How Mushi Mushi checks and tunes its classifier. A nightly judge scores diagnoses, candidate prompts are A/B tested, and a week-over-week drop raises an alert.
---

# Judge & self-improvement

Mushi Mushi doesn't ship a static prompt. The classifier is checked and tuned
through four loops: a nightly judge, prompt A/B testing, fine-tune export, and
drift detection.

---

## 1. Judge

`judge-batch` runs nightly on up to `judge_sample_size` (default 50) of the
newest classified reports that have not been judged yet. A separate judge call
(Claude Sonnet 5.5 by default, overridable with `project_settings.judge_model`,
with OpenAI GPT-5.4 as fallback) scores every component independently, then
combines them into a composite score.

The composite lands on `reports.judge_score` and persists in
`classification_evaluations` for audit. The [Judge dashboard](/admin/judge)
surfaces the trailing 30-day mean, per-component breakdowns, and A/B experiment
status.

---

## 2. Prompt A/B testing

Each classification stage carries a `stage1_prompt_version` and
`stage2_prompt_version`, plus the id of the exact prompt row that served it.
Grades are kept per row.

A prompt version never changes. Editing one saves a new version, so every
grade and check describes the text it measured.

A new version starts on **0%** of reports. To give it reports, or to make it
the one in use, a project **owner or admin** approves it in
[AI prompts](/admin/prompt-lab):

1. Run its **golden-set check**: a fixed set of made-up reports with known
   answers. It must reach the set's floor and score at least as well as the
   version in use.
2. Approve. The approval, the check's score and the approver's name go in the
   audit log.

An owner can approve without a passing check only with a written reason, which
is also logged.

Nothing is promoted automatically. When a version under test has at least
**30** grades and scores more than **5%** above the version in use, the nightly
run files a **suggestion**. A person still runs the check and approves.

The judge never grades its own prompts, and judge prompts are never A/B split:
a new judge prompt is checked against the judge golden set and switched by an
owner or admin.

All counters are project-scoped. Your prompts never leak into another
project's tests.

---

## 3. Fine-tune export

The Fine-Tuning page exports the best-scoring classifications, validates the
resulting model against an offline eval harness, and promotes the winner with
a single click.

Validation runs an offline benchmark and refuses to promote a candidate whose
judge mean is below the current production prompt's mean. If the candidate
loses, the UI offers **Reject** with a one-line reason that's archived for
future tuning runs.

---

## 4. Drift detection

After each run, `judge-batch` compares this week's mean judge score with last
week's (`weekly_judge_scores`). If it dropped by more than **10%**, it posts a
"Classification drift alert" to the project's Slack webhook. This is an early
signal that a model update or prompt change has made diagnoses worse.

It also compares each (stage, prompt version, model) on its own
(`weekly_prompt_scores`), so one version or one model change going bad is
named instead of averaged away. Judge and AI prompts show these weekly grades.

| Signal | Threshold | Action |
| ------ | --------- | ------ |
| Weekly mean drop | > 10% vs. the previous week | Slack drift alert |
| One version or model drops | > 10% week over week, ≥ 5 grades each week | Slack alert naming the version and model |
| Candidate A/B win | ≥ 30 evaluations and > 5% higher mean | A suggestion for an owner or admin to review |
| Fine-tune validation | Must beat production mean | Promote or reject |

---

## See also

- [Admin → Judge dashboard](/admin/judge) — live 30-day mean, per-component scores, active A/B experiments.
- [Admin → Fine-tuning](/admin/fine-tuning) — step-by-step pipeline UI.
- [Concepts → Classification pipeline](/concepts/classification) — how reports are classified before the judge scores them.
