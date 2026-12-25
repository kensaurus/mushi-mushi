<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0133. Every judgement shows how likely, how much evidence, and what to do, apart

Status: Accepted (2026-12-08). The owner asked to take the "score and confidence" design (v0.3,
2026-12-08) apart and fold what holds into Mushi's backbone. The lead decided the details on the
owner's delegation. The Context table is corrected by [0134](0134-fix-offers-follow-what-shipped.md):
most of the number is Stage 1's, not Stage 2's.
Date: 2026-12-08
Serves promise: N4 (displays agree with reality) and N7 (join what the user felt with what the
system saw), ADR [0131](0131-the-experience-promise-and-seven-promises.md)

## Context

Mushi showed one number for three different things. "95% confidence" under a bug meant how sure
the model said it was, it hid how much evidence there was (often only the report text, with the
deeper diagnosis not run), and the Fix offer acted on it as if it were a probability. A read-only
check on 2026-12-08 over 2,694 reports with a stage 2 confidence:

| Stage 2 said | Share of reports | Fix attempts that shipped | Reports dismissed |
|---|---|---|---|
| 0.95 or more | 65% | 47% | 29% |
| 0.80 to 0.95 | 18% | 43 to 51% | 21 to 30% |
| 0.60 to 0.80 | 8% | 37% | 40% |
| below 0.60 | 8% | 27% | 51% |

*Corrected by [0134](0134-fix-offers-follow-what-shipped.md) (2026-12-08):* the first column is the
report's stored confidence, which is Stage 1's on 1,882 of 2,698 reports with one (re-read later that day), Stage 2's on 578 and
a check's own value on 236. At 0.95 or more, 1,758 of 1,762 never ran Stage 2.

The number rises with the outcomes, weakly, and two in three reports claim 95% or more. It is not
a probability. Shown as one, it is the `mis` breakdown, in Mushi's own console.

The design memo draws on Keynes (the probability of a claim and the weight of the evidence behind
it are different quantities), the IPCC (likelihood and confidence are reported separately),
Husserl (evidence comes in degrees of fulfilment), proper scoring rules (a stated probability must
be scored against what happened), SSVC (decide an action, not a score) and Peirce (signs that point
by cause, by likeness or by convention). It also proposes a System One judge model for cost. On
Mushi's data the cost case does not hold: stage 2 classification cost $0.56 in the last 30 days.
Its value is elsewhere: it returns calibrated probabilities that can be scored.

## Decision

1. **Three fields, never one number.** Every judgement Mushi shows about a bug (its breakdown, a
   layer-trace hypothesis, a fix offer) carries, apart:
   - **how likely** (`p`): a probability only once it is calibrated, that is, scored against
     outcomes (person corrections, shipped and reverted fixes). Until then `p` is empty and only
     the model's own number is kept, as `p_raw`, never shown;
   - **how much evidence** (`E0`–`E4`, below);
   - **what to do**: the action the console offers.
2. **The evidence ladder**, from fulfilment (Husserl) and kinds of sign (Peirce):

   | Level | Name shown | When |
   |---|---|---|
   | E0 | Guess | A model read the words only |
   | E1 | One sign | One kind of evidence: the report's words, a screenshot, or a log or trace |
   | E2 | Two kinds of evidence agree | Two different kinds agree: words and a picture, words and a trace, a picture and a trace. Two reports are still one kind |
   | E3 | Reproduced | A test or an agent reproduced it |
   | E4 | Confirmed live | A deploy containing the fix reached production and the signal stopped |

   A contradiction between kinds (the screen said saved, the log says failed) lowers the level by
   one and is kept: it is how `mis` is found. "Fixed" is said only at E4 (ADR 0131's repair rule,
   generalised).
3. **No unscored number is shown.** Self-reported model confidence is not displayed as a
   percentage anywhere. A probability appears only once calibrated, and then always next to its
   evidence words ("likely, two kinds of evidence agree"). Internal thresholds that already use the
   self-reported number (ADR 0075's Fix offer at 0.8) keep working until a superseding ADR, with the
   table above as the case for changing them.
4. **Known, likely, predicted.** A breakdown is `known` when a person reported it, `likely` when
   only Signals suggest it, and `predicted` when a check or a contract says it will happen. The three
   are shown side by side; ranking uses the strongest. (Adapted from CISA KEV, NIST LEV and FIRST
   EPSS for exploited vulnerabilities.)
5. **Provisional until reproduced.** A breakdown below E3 is provisional. Relabels are kept
   (who, from, to, why). A person's label is never overwritten by a model. Person corrections are
   the calibration data, so the console asks for them in one click and one line.
6. **An exit for what does not fit.** Every classification may answer "none of these kinds". Those
   reports are read by a person each week; a new kind is proposed only when five or more share a
   name and two raters agree (κ ≥ 0.6). `mis` itself was found this way.
7. **A System One judge, in shadow first.** TypeSafe's Jev (through OpenRouter, a listed vendor,
   ADR 0100) labels each report's breakdown with calibrated probabilities on the owner's own apps
   (release flag `ebt_sys1_shadow`). It never sets the label, lowers a priority or closes a report:
   a report's own text could steer it. Its answers are kept beside stage 2's so agreement and
   calibration can be measured before anything acts on them.

## Consequences

- The bug page stops saying "95% confidence". It says what the evidence is.
- Calibration becomes possible: person corrections and fix outcomes are the scored ground truth.
- Deferred, each a gap in `docs/experience/promise-map.md` until built: accumulating weak Signals
  into a "likely" score over time (LEV-style), conformal prediction sets and finite-sample
  auto-accept thresholds, retraining an open decision model (Kev) on Mushi's corrections, mining the
  "unknown knowns" (suppressed lints, skipped tests, known issues left open), and a map of where
  Mushi cannot see at all (no telemetry, no widget, silent user groups).
- The largest model spend is the fix review (about $25 in 30 days, mostly input tokens with little
  cache reuse). That is a cost task of its own, not part of this ADR.

## Rejected

- **A single composite score per bug or screen.** It hides the three things this ADR separates,
  and a score that becomes the goal stops pointing at the experience (Goodhart).
- **Yes/no gates in decision order as the System One signal.** On 50 reports they over-fired and
  agreed less with the consensus than the model's own single choice (72% against 81%).
- **Routing on the "none of these" answer now.** As first worded it fired on 38% of reports; it is
  recorded and reworded before it routes anything.
- **Changing the Fix offer threshold in this ADR.** The evidence says it should change; the change
  is the owner's, in its own ADR.

## Addendum (2026-12-09): the System One judge reads what stage 2 reads

The owner's review (P1-7) found that the two judges did not read the same thing: stage 2 labels the
breakdown from stage 1's extract and the reporter's "what happened?" choice, while Jev read up to
6,000 characters of the report's own description plus the expected and actual result. Decided on
the owner's delegation:

- **Jev gets the same input as stage 2**: the extract (symptom, action, expected, actual) and the
  reporter's choice (only a value from the fixed list), never the raw description
  (`buildSys1State` in `_shared/system-one.ts`; the call in `classify-report`).
- **Why.** *Comparability:* §7 keeps Jev's answers beside stage 2's to measure agreement. With
  different inputs a disagreement could be the input, not the model, and the number would not say
  which. *Injection safety:* the raw description is the text a hostile reporter controls most
  directly. A decision model can only pick from fixed options, but it can still be steered to the
  wrong one, and the air gap stage 2 keeps for its own output is the simpler rule to hold for both.
  *Not cost:* Jev's input costs a fraction of a cent either way.
- **Still open: summaries may hide `mis`.** The first study found that a short summary hides "the
  status said running" details, so reading the extract may undercount `mis` for both judges. It is
  measured, not assumed: `tools/ebt-judge/run.mjs --input extract|raw` scores the owner's private
  sample both ways (validation.md, "Limits"). If raw text finds clearly more `mis`, the fix is a
  field in the extract for what the screen said, not raw text past the air gap.
- Promotion of Jev beyond shadow, and its one threshold, are in
  [ADR 0138](0138-promoting-the-system-one-decision-model.md).

**Addendum 2026-12-09 (review r2 P1-C).** The console's evidence ladder shows the evidence that the
bug happened (kinds of sign, a stored reproduction); a first read no longer holds it at One sign.
The bug page states three claims apart: what happened, how it broke ("First read, not checked yet"
until Stage 2 or a person), and whether it is fixed (never "Fixed" before E4). One recount
(`happenedEvidence`, `apps/admin/src/lib/assessment.ts`) feeds the page, the Bugs row's evidence
hover and the diagnosis graph. The server still stores a first read's grade at E1
(`STAGE1_MAX_LEVEL`).

## Addendum (2026-12-24): the System One shadow is gone

§7 and the 2026-12-09 addendum no longer apply. The shadow and its flag `ebt_sys1_shadow` were
removed: ending it needed 200 labels made by a person, and nobody will make them, so it sent text to
another vendor for an answer nothing would ever read. Stage 2's breakdown, the evidence ladder and
the rest of this ADR stay as they are. Answers already stored under `experience.sys1` stay with
their reports. See [ADR 0138](0138-promoting-the-system-one-decision-model.md).
