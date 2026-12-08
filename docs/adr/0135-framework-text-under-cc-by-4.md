# 0135. The framework text is CC BY 4.0; the code that implements it keeps its licence

Status: Accepted (2026-12-08). The owner of kensaurus LLC approved the free IP steps from the
lead's research; the lead decided the details on that approval.
Date: 2026-12-08
Serves promise: none directly. It licenses the text that defines all seven (ADR
[0131](0131-the-experience-promise-and-seven-promises.md)) and changes no product behaviour.

Related: [`LICENSE`](../../LICENSE), [`LICENSES/CC-BY-4.0.txt`](../../LICENSES/CC-BY-4.0.txt),
[`docs/legal/NOTICE`](../legal/NOTICE), [`docs/legal/TRADEMARK.md`](../legal/TRADEMARK.md),
[`CITATION.cff`](../../CITATION.cff), ADR [0036](0036-licensing-posture.md) (licensing posture).

## Context

ADR 0131 adopted the experience promise, the seven promises and the Experience Breakdown
Taxonomy, and ADRs 0133 and 0134 added the evidence ladder and the rule that fix offers follow
what shipped. The text lives in `docs/experience/`, those three ADRs and three public docs pages.
Until this ADR it fell under the root LICENSE's "everything else" clause, so it was MIT: anyone
could copy it, and the MIT notice is easy to drop when prose is quoted rather than vendored.

What a licence can protect here is narrow:

- **Copyright covers the text, never the method.** US law excludes any "idea, procedure,
  process, system, method of operation" (17 U.S.C. §102(b); Baker v. Selden, 1879). Japan's
  Copyright Act protects only the creative expression of thoughts or sentiments (art. 2(1)(i)),
  and the Supreme Court's 江差追分 decision (2001-06-28) held that sharing ideas or facts with a
  work, without its creative expression, is not adaptation. Anyone may apply the seven promises
  or classify reports with the 13 codes in their own words, whatever licence we pick.
- **What we can ask for is credit when the text itself is copied.** CC BY 4.0 does that: it
  allows copying and adapting, for any purpose, as long as the copier credits the source, links
  the licence and says what they changed. Precedents for framework text under Creative Commons:
  the C4 model (CC BY 4.0) and Diátaxis (CC BY-SA, with a CITATION.cff).

All of this text was written for kensaurus LLC on 2026-12-08 under the owner's account; it has no
outside contributions, so the company can relicense it.

## Decision

1. **The written framework is licensed under CC BY 4.0**: everything in `docs/experience/`,
   ADRs 0131, 0133 and 0134, and the docs pages `apps/docs/content/concepts/experience-promise.mdx`,
   `how-it-broke.mdx` and `evidence-not-confidence.mdx`, including the diagrams drawn inside them
   (the mermaid chart and the inline SVG ladder are part of those pages, so the page licence
   covers them), and the copies generated from those pages under `apps/docs/public/`
   (`llm-md/concepts/` and their sections of `llms-full.txt` and `llms-ctx.txt`). The verbatim
   legal code is in `LICENSES/CC-BY-4.0.txt`.
2. **ADR 0132 is not included.** It is product policy (who must read a high-risk diff), not
   framework text, and stays MIT with the other ADRs. This ADR stays MIT too.
3. **Earlier copies keep their MIT terms.** Anything copied from a commit before the one that
   relicensed these files keeps the MIT terms it came with; the licence change applies forward.
4. **Code keeps its directory's licence.** The code that implements the framework stays where
   it is licensed: `packages/server` AGPL-3.0-only, `tools/ebt-judge` MIT under the root LICENSE.
5. **Names and marks are untouched.** CC BY 4.0 grants no trademark rights (its §2(b)(2)), and
   the root LICENSE says so. The names "experience promise" and "Experience Breakdown Taxonomy"
   are not claimed as marks; `docs/legal/TRADEMARK.md` says how to use them (refer to the
   framework, say "based on" or "compatible with"; do not present a modified version under the
   same names or claim endorsement).
6. **Each licensed file says so.** An SPDX line `CC-BY-4.0` heads every `docs/experience/*.md`
   and the three ADRs (an HTML comment) and follows the frontmatter of the three `.mdx` pages
   (an MDX comment, since MDX rejects HTML comments). The root LICENSE, `docs/legal/NOTICE`
   (with a suggested attribution line), `CITATION.cff` and the docs site footer state the split.

## Consequences

- Copying the framework text now carries a duty to credit and link it; the suggested line in
  `docs/legal/NOTICE` makes that easy to meet.
- GitHub's "Cite this repository" shows `CITATION.cff`'s `preferred-citation`, which is the
  framework, not the software.
- The repository now has four licence regimes (MIT, AGPL-3.0-only, the Enterprise Edition
  licence, CC BY 4.0) plus the all-rights-reserved brand assets. A new framework document must
  either go in `docs/experience/` or be added to the list in the root LICENSE and NOTICE.
- The owner's framework wording that also appears in code or in other files (the stage 2
  prompt, `tools/ebt-judge/rubric/ebt_rubric.md`) is available under that file's own licence
  too; CC BY 4.0 governs the paths listed in Decision 1, not every place the words occur.

## Rejected

- **Registering the copyright** (US Copyright Office, or Japan's voluntary registration):
  little value for text anyone may restate in their own words, and the parts drafted with AI
  assistance would have to be identified and excluded from the claim.
- **CC BY-SA 4.0**: its share-alike clause is compatible with GPLv3 one way only (BY-SA into
  GPLv3, not back), and it discourages teams from adopting the framework in their own internal
  docs, which is the point.
- **Trademarking the framework names**: "experience promise" and "Experience Breakdown
  Taxonomy" describe what they name, so registration is unlikely and enforcement would cost
  more than it protects. The "Mushi Mushi" mark is the one worth filing (classes 9 and 42,
  `docs/legal/TRADEMARK.md`).
- **Leaving it MIT**: MIT asks for the notice to travel with "copies or substantial portions of
  the Software", a poor fit for prose quoted in an article or a slide.
