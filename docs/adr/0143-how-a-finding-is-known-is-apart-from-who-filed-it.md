<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0143. How a finding is known is apart from who filed it

Status: Proposed (2026-12-17). Written by an agent from the owner's fifth review of the console.
Date: 2026-12-17
Serves promise: N4, N7 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0133](0133-every-judgement-shows-likelihood-evidence-and-action-apart.md) (its evidence
levels grade a fix and a breakdown; these grade a finding), and rule 2 of `_shared/reporter-kind.ts`.

## Context

- A report said who filed it and nothing about how they knew. A finding an agent worked out by reading
  code sat beside a bug a person ran into, under the same heading.
- An agent's own account files through a console session, so the rule "filed in the console is the
  team's" stored 280 of its findings as the team's own in three days. They then counted as felt by the
  team, and made up most of every app's reports for the week.
- "Verified" in a report's text was whatever its author wrote.

## Decision

1. **Three fields on a report**, filled on insert and settable by the routes that file:

   | Field | Values |
   |---|---|
   | `known_by` | `lived`: someone ran into it. `observed`: it was measured, or seen in the running app. `inferred`: it was worked out from code or settings |
   | `evidence_level` | `suspected`: one model says so. `verified`: checked against the code by a model of another family, or read from the thing itself by a fixed check (the database's own advisor and policies, the lockfile against the advisory feed, a live probe). `reproduced`: it was seen happening |
   | `risk_kind` | `security` or `data_loss`: a harm that may not have reached anyone yet |

   A person's own report has no evidence level. A finding with none reads as suspected. Only a verified
   or reproduced finding may be drawn red.
2. **A caller never says "verified".** It names the audit run and the finding. Mushi Mushi reads the
   verdict that a completed verification run stored, and that run could not use the author's model
   family. When a verification ends, the reports already filed from its audit get their verdicts too.
   "Reproduced" needs the steps, which are kept. No claim lowers a level.
   - Why another family: models favour their own output
     ([Panickssery et al., NeurIPS 2024](https://arxiv.org/abs/2404.13076)). That was shown on
     summaries; applying it to code findings is our inference.
   - Why evidence ranks beside severity: CISA's
     [SSVC](https://www.cisa.gov/ssvc) asks first whether exploitation was seen.
3. **An agent's account files as an agent**, whatever door it used. The route stores it, because the
   database cannot read which accounts are agents'.
4. **Inferred findings are in no promise's count**, for either audience, and not in "Where flow breaks":
   nobody's flow broke. That includes the repair counts of N3 and N4: fixing one repairs nobody's
   experience. They have their own count (`readInCode`).
5. **A risk gets no experience breakdown.** The diagnosis stores `none` by rule, whatever the model said.
6. **A person's report stays as they lived it.** Nobody can relabel a user's or a tester's report as
   inferred or as a risk, and an agent cannot relabel a team member's. Otherwise a real user's report
   could be taken out of the promises. Anyone who may file can add the steps that reproduce it.
7. **Security has one line** (`GET …/security-line`, the console's route; this decision adds the
   levels): how many findings are open by evidence level, and how many are held, being fixed or
   waiting for a release. Counts only, never a title. A missing level reads as not rated.
8. **Privacy counts as security.** A report that shows one person's data to another is a security
   finding: `risk_kind = security`, and a hold whose written reason says security or privacy, in
   English or Japanese, marks it too (`_shared/security-words.ts`). A hold alone does not.

## Consequences

- The week's report counts drop sharply on every app once the agent's reports are corrected (282 on 2026-12-17), because most of them
  were an agent's. That is a correction, not an improvement, and the console should say so.
- The correction is a script that only reads unless told to write
  (`scripts/backfill-agent-report-provenance.mjs`). It saves each old value first and can undo itself.
- Other reports from before this change keep empty fields and stay in the counts.
- A verdict is matched to a finding by its title, or by its number alone. When two verdicts disagree, or
  the number carries another title, there is no verdict.
- An agent can still claim "reproduced" with invented steps. The steps are shown, so a person can check.

## Rejected

- **One "source quality" score**: it hides which of the three questions is weak.
- **Asking the filing model how sure it is**: that is the author grading itself.
- **Guessing the level from words in old reports**: most of them mention reproducing, and few did.
