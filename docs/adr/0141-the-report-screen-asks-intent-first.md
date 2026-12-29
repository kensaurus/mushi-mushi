<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0141. The report screen asks what you were trying to do first

Status: Accepted 2026-12-16 by the owner ("Yes, supersede 0070"), from the owner's audit of the
console and the reporter, 2026-12-16: widget order "① what were you trying to do (one line,
optional) → ② what happened (the existing breakdown chips) → ③ free text"; "Mushi Mushi derives the
category; it is no longer the first tile"; "remove the minimum character count"; "don't ask 'What
happened?' twice".
Supersedes ADR [0070](0070-report-screen-leads-with-colour-coded-type-tiles.md) (the report screen led
with six colour-coded type tiles); its type colours live on as described in Decision 4. Amends Plan
018 §1.1 (the minimum length).
Date: 2026-12-16
Serves promise: N1 (intent first: start from what the person was trying to do),
ADR [0131](0131-the-experience-promise-and-seven-promises.md)

## Context

- ADR 0070 put six type tiles (Bug, Slow, Looks wrong, Confusing, Idea, Other) above the text box.
  A reporter had to classify their problem before saying it, in Mushi Mushi's words, not theirs.
- ADR 0131 added "What happened?" (seven breakdown answers). For a Bug it replaced the type's quick
  picks, but the text box then asked "What did you do, and what happened?", and for Other "What
  happened?". The same question was asked twice.
- The classifier writes `reports.category` from the words in any case (classify-report). The tile
  was a first guess the reporter paid for.
- Send waited for 8 characters (4 in Japanese, Chinese and Korean), and the core pre-filter dropped
  anything under 10. A report like "Can't pay" or a picked answer with no words was refused.

## Decision

1. The report screen asks three things, in this order, all optional:
   ① "What were you trying to do?" (one line, stored as the report's intent);
   ② "What happened?" (the ADR 0131 answers);
   ③ "Anything else? What you saw, and what you expected" (free text). The free text never asks
   "What happened?" again, whatever the type.
2. The built-in type tiles are gone. The widget's first guess at the type comes from ②: "I don't
   know what to do" is Confusing, any other answer is Bug, no answer is Other. The classifier still
   writes the final category. A host's own `categories` show as tiles after the words; "It's an
   idea, not a problem" is a link, and an idea hides ①; its text goes along
   into the idea box.
3. No minimum length. Send needs any one thing: a line in ① or ③, an answer in ②, a quick pick, a
   pointed-at element or a screenshot the reporter took. With no free text the description is built
   from ① and ② (joined with " · "), so it is never empty. `widget.minDescriptionLength` is
   deprecated and ignored; the core pre-filter's default minimum is 1.
4. ADR 0070's colours stay: a host tile, or a type preset with `open({ category })`, still tints the
   header.

## Consequences

- One more line on the report screen; the six-tile grid is gone, so the screen is shorter overall.
- Reports arrive with the reporter's goal in `user_intent`, which the Stage 1 prompt already reads
  ("Intent: …") and the heuristic uses as the action.
- Shorter reports reach the classifier. The ingest padding of descriptions under 20 characters
  (api/helpers.ts) is unchanged.
- Reward points are unchanged. With no minimum, the 10-point `report.submitted` award is cheaper to
  earn with an empty-ish report; rewarding evidence quality instead is the owner's money decision,
  not made here.
- Tests and scripts that clicked `[data-category="bug"]` to start a report now fill
  `[data-role="trying"]` or pick an answer.
- React Native and Capacitor keep their own screens (BL-255); this changes the web widget only.
