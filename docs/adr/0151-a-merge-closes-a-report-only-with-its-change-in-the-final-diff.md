<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0151. A merge closes a report only when its change is in the final diff

Status: Accepted 2026-12-23 by the lead agent, under Kenji's general go-ahead of 2026-12-22. Kenji has
not reviewed it and can reverse it.
Date: 2026-12-23
Amends: ADR [0119](0119-shipped-is-what-the-customer-got-merged-is-the-attempts-own-pr.md)
(a batch that carries a fix's head commit shipped it as is: now its lines must be there too).
Builds on: ADR [0123](0123-a-fold-keeps-each-fix-as-its-own-commit.md) (one commit per fix in a batch).
Serves promise: N4 (ADR [0131](0131-the-experience-promise-and-seven-promises.md): what is shown agrees with reality)

## Context

On 2026-12-22 a batch pull request in one of our apps named a report when it opened, so Mushi
Mushi linked it as that report's fix. Later the same day a commit took the change back out, and the
text moved the report under "Taken out". The link was never read again. The merge set the report to
Fixed while the bug was still live.

A look back over 30 days (452 fixes in 98 merged pull requests) found the same thing once more on
that route, and 11 reports on a second route (4 were already corrected): a batch merged several fix
branches, then undid a fix or said in its text that it was not in it, and the fix branch's commit
was still in the batch's commit list. That counted as proof.

A false "Fixed" is worse than an open report: nobody looks at it again.

## Decision

1. **The merge asks again.** A pull request a person opened closes a report only when, as it merged:
   - its text still names the report on a `Mushi report:` line;
   - no part of the text says the fix is not in it. A heading, a bold label or a line that ends in a
     colon opens such a part: "Taken out", "Left out", "Not in this pull request", "Still open";
   - no later commit took the change back out;
   - at least 60% of the lines its commits left are in the final diff.
   Lines that cannot be compared, such as a picture, count while their files are in the final diff.
   When no commit names any listed report and nothing was taken back, the pull request as a whole is
   the fix, as before. When the commits name other listed reports and not this one, it stays open.
   A merge commit is nobody's change.
2. **A commit in the list is no proof.** A batch that carries a fix's head commit ships it only with
   60% of the fix's lines, in the batch's diff or in the files at its merge commit.
3. **Unclear means open, with the reason.** The attempt keeps the reason, the bug page says it, and
   the attempt lets go of the pull request, so the next one can be the fix.
4. **Unread means later.** When GitHub does not answer, no merge is recorded and the CI sync asks
   again. A commit list that was only partly read counts as unread. With no access to the
   repository, or when GitHub refuses the pull request (it moved, or access was removed), the
   timeline says so once. A timeout or a used-up quota passes by itself and stays silent.
5. The check sits inside `finalizeFixMerge`, so the webhook, the CI sync, the fixing sweep and the
   console cannot go around it.

## Rejected

- **Read the text again on every edit.** The text can be right and the code gone, and the reverse.
  Only the merge has the final diff.
- **Trust the text alone.** A commit can undo a fix without a word in the text.
- **Close and let the regression watch find it.** It sees errors, not a wrong label or a missing link.

## Consequences

- Some honest fixes wait for a person: the ones reworked in the same pull request until less than
  60% of the first lines are left. Over the same 30 days, 22 of the 78 fixes that shipped on their
  commit alone miss the bar or are left out by the text. 16 of those 22 were not fixed by that merge.
  A person has the way out: for a fix folded into a batch, **Shipped in PR #** on the bug page; for
  any report, closing it.
- A pull request that takes something back without saying for which report leaves every report open
  that no commit names. One commit per fix with its `Mushi report:` line (ADR 0123) avoids that.
- One merge costs a few GitHub reads per report, at most 60.
