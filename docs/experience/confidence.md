<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# How sure, how much evidence, what to do

[ADR 0133](../adr/0133-every-judgement-shows-likelihood-evidence-and-action-apart.md). Every
judgement Mushi shows about a bug keeps three things apart. Mixing them into one number is how a
console ends up saying "95% confidence" about a guess.

| Field | Question it answers | Shown as |
|---|---|---|
| `p` | How likely is it true? | A word, only once calibrated: almost certain · likely · more likely than not · unlikely · very unlikely |
| `grade.level` | How much did we actually see? | Guess · One sign · Two kinds of evidence agree · Reproduced · Confirmed live |
| action | What should happen now? | The button the console offers |

## Why two scales

Keynes separated the probability of a claim from the *weight* of the evidence behind it: more
evidence always adds weight, but can move the probability either way. "70% likely" from one report
and "70% likely" from twelve reports plus a reproduction are different states, and they deserve
different actions. The IPCC reports likelihood and confidence separately for the same reason.

## The evidence ladder

Evidence comes in degrees (Husserl: an empty intention is fulfilled step by step). A hypothesis
starts empty and gets filled by signs of different kinds. Peirce named three kinds, and they are
the useful split here:

| Kind | Points by | In Mushi |
|---|---|---|
| **symbol** | convention (words) | the report text, the reporter's "what happened?" choice |
| **icon** | likeness | a screenshot, a session replay |
| **index** | cause | console and network logs, a Sentry event, a backend span, a database row |

| Level | Name | Rule |
|---|---|---|
| E0 | Guess | a model read the words only |
| E1 | One sign | one kind of sign |
| E2 | Two kinds of evidence agree | two *different* kinds agree; two reports are still one kind |
| E3 | Reproduced | a test or an agent reproduced it |
| E4 | Confirmed live | a person confirmed it works (`verified`), a re-check passed, an acceptance check made from the report passed after the fix went live, or (kinds with a stop signal) Sentry has not seen it for 72 h since the fix went live ([ADR 0139](../adr/0139-fixed-means-confirmed.md)) |

- What counts as a sign is strict, so the ladder cannot be climbed with noise:
  - words count only when a person wrote them (their report, their "what happened?" choice); a
    Signal's or a check's generated text does not, so a rule or model alone is a Guess;
  - a console or network capture counts as a trace only when it shows something wrong (an error or
    warning line, a failed request or status 400 and up, a Sentry event, error breadcrumbs); the SDK
    attaches captures to almost every report;
  - a model writing that its test "supports" a hypothesis is not a reproduction: E3 needs a test or
    agent run that actually happened.
- The level is stored as a snapshot when the report is classified (`experience.grade`) and
  recomputed when shown, because some traces (backend spans) arrive later.
- A disagreement between kinds lowers the level by one and is recorded. The screen saying "saved"
  (a symbol) while the log says the write failed (an index) is exactly how `mis` shows up.
- The console says **Confirmed** only at E4 and **Live** below it, never "Fixed". A kind with no
  stop signal (`lang`, `void`, `body`, `hab`, most `exp`) reaches E4 only through a person or an
  acceptance check: silence from a page that cannot alarm is not evidence.
- Intent (N1) has only symbolic evidence. No amount of logging says what the person wanted, which is
  why the report's own words and the optional "what happened?" choice matter.
- Below E3 a breakdown is **provisional**. Relabels are kept: who changed it, from what, to what,
  and why. Meaning often settles only once the cause is known ("it doesn't work" turns out to be a
  write that silently failed).
- Every report gets a **first read** from Stage 1's quick sort (source `stage1`), because most
  reports never reach Stage 2. It is held at E1 at most, whatever the report carries, and never
  counts a picture: Stage 1 reads text only. When Stage 2 runs it grades the report afresh and a
  changed code is kept as a relabel. Home's "Where flow breaks" says how many of the week's reports
  have a diagnosis, a first read only, or nothing.

## Probabilities that are allowed on screen

- **Self-reported confidence is never shown as a number.** Models state high confidence whether or
  not they are right. On 2026-12-08, 65% of Mushi's reports carried a stage 2 confidence of 0.95 or
  more, and only 47% of their fix attempts shipped.
- **A probability is shown only once it is calibrated**: scored with a proper scoring rule (Brier)
  against outcomes, with at least about 30 labelled cases for that kind. Before then the console
  shows the evidence words alone.
- **Sources of calibrated probability**, in the order Mushi can use them: a System One decision
  model whose answers are probabilities by design (TypeSafe Jev, shadow mode first), agreement
  between independent raters (counting how independent they really are, since models share
  mistakes), and a model's own number after it is mapped onto observed frequencies.
- **The model's own number gates nothing** ([ADR 0134](../adr/0134-fix-offers-follow-what-shipped.md)).
  It did not rank which fixes shipped (rolling AUC 0.51), and most of it was Stage 1's. It stays
  stored as `p_raw` for calibration. See "What the Fix offer reads" below.
- **Screens scores follow the same rule.** A check is never summed up as one "typical score": Screens
  and Home say how its screens spread over the bands ("0 need work · 14 OK with problems · 56
  good") with the number of screens. A number out of 10 appears only on each screen's own tile.
- **Rare and costly beats frequent and cheap.** `reg` and `dup` that touch money or data are at least
  "fix next" whatever their probability: a lost save or a double charge is the tail, and averages
  hide tails.

## What the Fix offer reads

[ADR 0134](../adr/0134-fix-offers-follow-what-shipped.md). Whether a bug leads with Fix, and
whether Mushi Mushi may start a fix with no person, follows how often fixes for that **kind of
report** shipped, not how sure a model said it was.

| | Rule |
|---|---|
| Kind of report | How it was diagnosed (none, Stage 1, Stage 2, a check's rule) × where it came from (your app, the API, Sentry, an alarm, a check) |
| Counted | Nightly by judge-batch: fixes attempted in the last 60 days, and how many shipped with the signal not coming back (`fix_outcome_strata`) |
| Fix offer | A person's report leads with Fix. Any other report does too, unless no model read it, Stage 2 called it ambiguous (below 0.5), or its kind provably ships less than one time in three |
| No person | Automatic fixes and lanes run only on a kind whose exact lower bound reaches 0.5 (spend-down: 1/3), from 30+ fixes and 3+ projects. Unknown means no |
| On screen | The reason in words ("fixes for Sentry issues like it have rarely shipped lately"), never a number. A likelihood word for a kind only once its rate held for four weeks (`word_ready`) |
| After a failed fix | Needs you or Fix failed reads only the person rule and the two vetoes, not the counts, so the sidebar counts cost no extra read; automatic retries still stop after one failed try |

Why kinds and not a better-calibrated number: refitted week by week, no model built on the number
ranked which fixes shipped. Recalibration only corrected the average. The kind of report did
separate outcomes, from 18% (Sentry issues) to 73% (Stage 2 diagnoses of check findings).

## Known, likely, predicted

| Status | Means | Comes from |
|---|---|---|
| known | a person experienced it | a report, a reporter's confirmation, a replay |
| likely | probably experienced, nobody said so | Signals: rage clicks, slow interactions, retries |
| predicted | not experienced yet, expected | a check, a lint rule, a contract the code breaks |

The three are shown side by side and the strongest one ranks the item. "Likely but never known" on
a screen is itself a finding: people are hitting something and not telling us.

## What we don't know yet

| | Means | In Mushi |
|---|---|---|
| known knowns | checked | breakdowns at E2 or above |
| known unknowns | we know we can't tell | likely and predicted items; screens with no telemetry; user groups that never report |
| unknown knowns | the team knows and ignores | suppressed lint rules, skipped tests, known issues left open, workarounds in reports, "fixed" said before it was live |
| unknown unknowns | outside the taxonomy | reports that fit no kind: kept, read weekly, named |

"Zero reports" is two different things: nothing broke, or nobody can report. The console should
always say which (zero, measured; or not measured).

## Words

| p (calibrated) | Word |
|---|---|
| 0.95 or more | almost certain |
| 0.80 to 0.95 | likely |
| 0.50 to 0.80 | more likely than not |
| 0.20 to 0.50 | unlikely |
| below 0.20 | very unlikely |

Example: "Numbers don't agree. Likely, two kinds of evidence agree (report and database log)."
