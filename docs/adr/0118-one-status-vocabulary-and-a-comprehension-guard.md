# 0118. Checks say OK, Needs you, Not checked or Running, and a rendered page must read

Status: Accepted (2026-12-05). The owner said: "many uiux is not making any sense … i think
there is something inherently wrong with the latest uiux enhancement for mushi-mushi", and
asked for a console that is dense, minimal, flat (ADR 0099) and plain to someone who is not
an engineer. The owner delegated design and approval to the lead and its agents.
Date: 2026-12-05

Amends ADR [0107](0107-endpoint-probes-and-ready-to-ship.md) decision 10 (the row words and
the card's layout). Keeps 0107 decision 11: Not checked is never a pass, and the page never
reads "Ready" while a check did not run in full. Builds on `docs/DESIGN-SYSTEM.md` "One
status language" (connections keep `ConnectionStatus`) and ADR
[0099](0099-the-console-is-flat-ruled-and-dense.md) (one primary per section).

## Context

The console grew page by page. Each feature added its own status sentence, chips and raw
identifiers, and tests checked function, never whether a page reads. A live walk on
2026-12-05 (glot.it and the-wanting-mind, 1440 and 390 px) found:

- On Security, the "Next:" line repeated its row word for word, and "Nothing that ran blocks
  shipping" sat beside 5 and 10 open findings.
- One card used four status vocabularies ("Partly checked", "Not checked", "OK", "Go there")
  beside "Medium" and "Open".
- The scan command was printed three times on one page, once inside a status line.
- The drift finding listed 100 raw `public.table.policy` names, each with a tick box and a
  Keep/Remove badge, and the page scrolled sideways on a phone.
- On Fix progress, the top stuck reason was said four times, and one section had four solid
  buttons.

The rules against all of this already existed in prose ("say a thing once", "one status
language", "ids only in Developer details"). No check enforced them.

## Decision

1. **Four words for a check, a verdict, a health row or a stage.** `StatusWord`
   (`components/ui/StatusWord.tsx`, words in `lib/statusWords.ts`) shows the signal kit's mark
   and one of these words:
   - **OK**: checked recently, nothing needs you.
   - **Needs you**: a person must look. The mark is red when it is serious (critical or
     high, a held fix), amber otherwise.
   - **Not checked**: no proof either way. It never ran, ran over 7 days ago, ran only in
     part, or is not set up.
   - **Running**: a check is running now.

   A connection keeps `ConnectionStatus`. "Blocks", "Partly checked", "To fix" and "Healthy"
   are retired as status words. A check that ran in part and found something reads Needs
   you; one that found nothing reads Not checked.
2. **"Ready to ship?" is one sentence, then one row per check.** The sentence counts the
   rows' own words, from the same function (`shipTally`): "Not ready yet: 2 need you, 2 not
   checked, 1 OK." Each row is the check, its word, one reason, and a link named for where it
   goes ("Set it up", "Open probes"). There is no "Next:" line and no grouped "did not run"
   line. The verdict's states and their order stay as in 0107.
3. **Raw values sit behind a disclosure.** SQL names, UUIDs and commands go behind `Details`
   (`components/ui/Details.tsx`) inside a row, closed by default and labelled by what is
   behind it ("Review the 100 objects"). Page-level developer values stay in
   `DeveloperDetails`.
4. **A comprehension guard.** `lib/comprehension.ts` reads a rendered page the way a person
   sees it: a closed `<details>` shows only its summary, and `sr-only` and `aria-hidden` text
   is skipped. It lists three things:
   - a sentence of 6 or more words shown twice;
   - a schema-qualified SQL name, a UUID or a CLI command outside a closed `<details>`;
   - a status word outside the four.

   A covered page's test asserts the list is empty. `design-system/comprehension.test.tsx`
   holds the covered pages, and that list only grows.

## Consequences

- Security, Fix progress and Home's release card are covered first. Workers, Settings › AI
  keys and All attempts follow in the next batch.
- A page that wants to repeat a sentence on purpose (one per list row) passes `allowRepeats`
  and says why.
- "Blocks" no longer appears as a word. Seriousness is the red mark, and the headline leads
  with "Not ready to ship".

## Rejected

- **Keeping "Blocks" as a fifth word.** A person reads "Blocks" and "Needs you" as two kinds
  of work. Both mean "look at this". Seriousness is the colour, and the headline says it.
- **A visual or LLM review for comprehension.** It is slow, varies between runs, and cannot
  run on every PR. Repeats, raw ids and off-vocabulary words are mechanical, so code catches
  them.
- **An ESLint rule on string literals.** Repeats appear only once a page is rendered: the same
  sentence comes from two components. The guard reads the rendered DOM.
