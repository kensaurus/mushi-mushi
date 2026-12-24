<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0138. The System One decision model stays display only until it beats stage 2 against people

Status: Accepted (2026-12-09); ended 2026-12-24, the shadow was removed (addendum below). The owner's north-star review (P1-9) asked for the conditions under
which Jev may act and for one threshold in code and docs. The lead decided the details on the
owner's delegation. Extends ADR [0133](0133-every-judgement-shows-likelihood-evidence-and-action-apart.md) §7
(Jev in shadow) and reuses the per-kind bound of ADR [0134](0134-fix-offers-follow-what-shipped.md).
Date: 2026-12-09
Serves promise: N4 (displays agree with reality) and N7 (join what the user felt with what the
system saw), ADR [0131](0131-the-experience-promise-and-seven-promises.md)

## Context

Since 2026-12-08 TypeSafe's Jev labels each diagnosed report's breakdown in shadow (release flag
`ebt_sys1_shadow`, owner's apps only) and the answer is kept in `reports.experience.sys1`. ADR 0133
said it acts on nothing until agreement and calibration are measured, but not what "measured" means,
so nothing could ever end the shadow, or a busy week could end it too early. The numbers so far
(validation.md) are on 50 one-line summaries against four other models, not against people:

- 81% agreement with the consensus; at p_top ≥ 0.6 it answered 72% of items and agreed on 94%;
  at ≥ 0.9, 58% and 92%;
- the "none of these" answer (`unlisted`), as first worded, fired on 19 of 50 (38%).

Two thresholds were in circulation: 0.6 in code (`SYS1_CONFIDENT_P`) and 0.9 in prose.

## Decision

1. **One threshold.** `SYS1_CONFIDENT_P` = 0.6 in `_shared/system-one.ts` is the only Jev threshold;
   validation.md states it beside its numbers (72% answered, 94% agreed) and keeps 0.9 only as a
   comparison row. Nothing in the code or the sample argues for 0.9: it agreed no more and answered
   less. A test (`system-one.test.ts`) keeps the doc and the constant equal.
2. **Until every condition below holds, Jev is display only.** It never sets `eb_primary`, never
   lowers a priority, never closes, routes or confirms anything.
3. **Promotion conditions**, all of them, checked on the same reports:
   - **Time and volume:** at least 2 weeks of shadow running, and at least 200 person-labelled
     items. A person-labelled item is a report from a random sample of those both Jev and stage 2
     answered, labelled by a person who sees neither answer. Corrections from the bug page do not
     count: people correct only when they disagree, so agreement on them is near zero by
     construction (`judge-breakdown.ts`).
   - **At least as good as stage 2:** Jev's Cohen κ against the person labels is at least stage 2's
     κ on the same items (13 codes plus `none`), with the paired bootstrap interval of the difference
     reported beside it.
   - **Per kind, with a finite-sample bound:** Jev may confirm a breakdown on its own only for a kind
     (a code) where, among labelled items it answered at p_top ≥ 0.6, the exact (Clopper–Pearson)
     lower bound of its agreement with the person, at δ = 0.1 and Bonferroni over the 14 codes,
     reaches τ = 0.9, with n ≥ 30 for that code. The same test as ADR 0134 §4: risk control per kind,
     fail closed. A kind keeps the right until its bound falls below τ − 0.05 on a later 4-week
     window.
   - **`unlisted` reworded first:** after rewording, `unlisted` fires on at most 10% of the labelled
     items (38% today).
4. **What promotion allows, per certified kind:** Jev's answer may stand in for stage 1's first
   read (source `sys1`, at most E1, still provisional). It never replaces stage 2's or a person's
   label; a disagreement with stage 2 is shown, not resolved. On customers' apps it also needs the
   30 days' notice in the privacy policy (v14), as the shadow does.
5. **τ = 0.9 and δ = 0.1 are judgements**, made on the owner's delegation: a wrong breakdown shown as
   settled misleads (the `mis` this framework exists to prevent), so the bar is higher than 0134's
   0.5 for a fix attempt, whose cost a person still reviews.

## Consequences

- The shadow has an end, and it is a number anyone can recompute: the Judge page's agreement line,
  the labelled sample and the per-kind bounds.
- Nothing changes today. The blind labelling queue the conditions need does not exist yet; it is a
  gap in `docs/experience/promise-map.md` (N7) until it does.
- Jev and stage 2 read the same input since the 0133 addendum, so the κ comparison compares models,
  not inputs.
- Kinds with few reports (`ack`, `con`, `dup`, `hab` had none in the first sample) will take longest
  to certify; until then they stay display only even if the overall κ passes.

## Rejected

- **0.9 as the threshold.** On the sample it agreed no more than 0.6 (92% against 94%) and answered
  fewer reports (58% against 72%).
- **Promoting on agreement with the four-model consensus.** That measures reliability against other
  models, which can share a bias; promotion needs agreement with people.
- **Promoting on bug-page corrections.** Those are only the disagreements (see 3).
- **One global switch instead of per kind.** A good overall κ can hide a kind Jev gets wrong; ADR
  0134 rejected the same shortcut for fix offers.

**Addendum 2026-12-09 (review r2 P2-C).** The blind labelling queue exists: Judge page, "Label blind"
(table `breakdown_person_labels`, migration `20261216123800_breakdown_person_labels.sql`). It shows
Stage 1's extract and the reporter's choice only, never the description, Jev's answer or Stage 2's.
Items are reports both Jev and Stage 2 answered; disagreements between Stage 1 and Stage 2 come
first, so the queue is not the random sample this ADR asks for. Each label stores why it was shown
(`queue_reason`: split or sample), and κ and the per-kind bounds are computed on the sample labels
alone. "Can't tell" is stored and not counted. One hole in the blindness: a labeller could open the
report itself. About 20 labels a week reaches 200 in 10 weeks.

**Addendum 2026-12-24: ended without a promotion.** The shadow was removed (code, release flag
`ebt_sys1_shadow`, the Judge page's "Label blind" queue and its routes). The conditions in §3 needed
200 person labels; nobody will give them, so the shadow could never end by its own rule, and until
then it sent text to another vendor for an answer nothing reads. No condition was loosened and Jev
never acted on anything. The table `breakdown_person_labels`, the function
`report_experience_set_sys1` and the stored answers stay in the database, unread. The conditions
above still describe what a second model would have to show; trying one again needs a new ADR that
says who labels.
