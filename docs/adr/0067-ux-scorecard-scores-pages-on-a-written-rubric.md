# 0067. The UX scorecard: every page scored on a written rubric, problems filed by root cause

Status: Accepted 2026-11-21 by the owner. Built on the owner's request of the
same day; it moves the line ADRs 0020, 0021, 0045 and 0040 draw on model
judgement. Date: 2026-11-21

Related: ADR [0045](0045-ux-audit-finds-bugs-on-signed-in-screens.md) (UX
audit), ADR [0020](0020-local-ux-loop-runs-agents-in-the-cli-process.md) and
[0021](0021-a-second-model-may-veto-a-kept-ux-step.md) (the loop and its
checker), ADR [0040](0040-site-audit-deterministic-live-site-checks.md) (site
audit), ADR [0039](0039-better-models-make-mushi-better.md) (facts in code,
judgement to the model), ADR [0065](0065-code-audit-root-cause-identity.md)
(one report per root cause), `_shared/ux-scorecard.ts` (kept byte-identical in
`packages/ux/src/scorecard-rubric.ts`), `_shared/ux-scorecard-io.ts`,
`api/routes/ux-scorecard.ts`, `packages/ux/src/scorecard.ts`,
`apps/admin/src/components/ux-runs/UxScorecardView.tsx`, migration
`20261121190000_ux_scorecard.sql`.

## Context

On 2026-11-21 an agent scored all 75 pages of Mushi's own console by hand, with
a 1–10 score per page, its top problems with fixes, and eleven root causes
that cut across pages. The two worst were a status the page contradicted (Checks
said "Not run yet" next to 7 of 7 passing tests) and raw machine values
("34865m old"). The owner asked: "isn't this kind of audit available in
mushimushi in the first place… mushi console should be able to do the above."

Mushi had the parts and no scorecard:

- `mushi-ux audit` (ADR 0045) captures signed-in pages and files measured
  defects. It drops every judgement that is not a concrete visual defect, so it
  cannot see a misleading status, jargon, a page that does not say what it is
  for, or two pages that disagree. It gives no score, keeps its findings on the
  machine and dedupes per page and rule.
- The site audit (ADR 0040) and the site watch read public pages through
  Firecrawl, without a browser.
- The UX loop's judge compares a screen before and after an edit.
- Nothing stored a page's score, so nothing could show a page getting better.

## Decision

1. **A written rubric of eight dimensions**, each scored 1–10 against the same
   five anchors: clarity, hierarchy and density, consistency with the app's own
   pages, states (loading, empty, error, locked), truthfulness (does the page
   claim what its own data contradicts, is the scope right), copy (raw values,
   jargon, tab title), accessibility and performance feel. The rubric and its
   anchors are in code (`UX_RUBRIC`, `UX_SCORE_ANCHORS`) and versioned
   (`UX_SCORECARD_PROMPT_VERSION`). No page of any app is named in the prompt.
2. **Facts in code, judgement to the model** (ADR 0039):
   - The capture records what a person meets: the browser tab title, the
     breadcrumb, headings, visible text (with banners and toasts outside the
     main content), controls, a screenshot at about one second and one once the
     page settles, the measured settle time, serious and critical axe results,
     sideways scroll and layout shift.
   - The settle time caps the performance score and the axe results cap the
     accessibility score (`performanceCap`, `accessibilityCap`).
   - The model scores each dimension and names at most five issues. Each issue
     quotes its evidence, names a fix and, when it likely comes from something
     shared, that shared root. It also lists the page's claims (statuses and
     counts) for the cross-page check.
   - The overall score is computed, not asked: 0.5 × the mean + 0.5 × the
     worst of the dimensions it counts, so one misleading status drags a page
     down. (The first text said 0.55 and 0.45; the code has always used 0.5
     and 0.5. Corrected 2026-11-30.)
   - An answer missing a dimension is refused. An issue worded as taste, under
     0.5 confidence, or without evidence or a fix is dropped. Evidence is
     checked against the page's own text (`evidenceSeen`).
3. **Root causes across pages.** Code groups issues whose shared root names the
   same thing in the same dimension, or that quote the same evidence. One more
   model call per run, text only, merges reworded causes and finds
   contradictions between pages' claims. Its causes must cite issues or pages
   that exist.
4. **One report per root cause** (ADR 0065's shape):
   - A cause's identity is `pattern_key = ux:<dimension>:<slug>`. An earlier
     run's open key is reused when the cause names the same thing, so a
     rewording keeps its report.
   - The new source is `ux_scorecard`, a `check` source. It has its own partial
     unique index: one open report per (app, pattern key).
   - A run files at most 5 causes and an app holds at most 15 open ones. A
     cause is filed only when it spans pages, is a contradiction, or is high
     severity, and only with evidence seen on the page (or confidence 0.8 or
     more).
   - A cause whose key is already open only refreshes that report's
     `affected_screens`. Per-page issues stay on the scorecard.
5. **Where it runs.** `mushi-ux scorecard` captures on the person's machine,
   with the audit's cached signed-in profile and its read-only write guard. It
   never clicks; it only navigates.
   - `--score-via server` sends each page to `POST …/ux-scorecard/:run/score`.
     That call runs the app's own Claude or OpenAI key first, then the platform
     route `ux-scorecard` (tier standard) on kenji, through
     `withAnthropicOrOpenAi`. One request is one model call.
   - `claude-code`, `cursor` and `anthropic-api` score on the machine with the
     same module, for self-host and for runs before the server is deployed.
   - `--from-captures` scores captures another driver wrote in the same layout.
     Example: a page opened inside a browser session that is already signed in,
     where a second browser on the same profile would sign the owner out.
6. **Storage.** A run is a `ux_runs` row of kind `scorecard`. Each page is a
   `ux_surfaces` row with `score`, `scorecard` (the eight scores, the issues and
   the claims) and `facts`. A page's trend is its score across runs, by
   `(project_id, path)`, where path keeps the view
   (`scorecardPageKey`: `/team?view=sso` is its own page). The viewport is per
   app (`project_settings.ux_scorecard_viewport`, default `1440x900`:
   desktop-first; a phone-first app sets `390x844`).
7. **The console** shows it on `/ux-runs?view=scorecard`: pages worst first,
   with the trend, the weakest dimensions and the top problem; the root causes
   with their fix, their pages and the report each was filed as.

## How this squares with ADRs 0020, 0021, 0045 and 0040

Those ADRs keep taste out of what Mushi files. They cite Baymard's 80% error
rate for GPT-4 UX audits and UICrit's 13% of valid zero-shot critiques. This
ADR keeps that line for filing and moves it for scoring:

- A score is advisory and shown, never filed. A person reads it next to the
  evidence.
- What is filed is a root cause with quoted evidence, found on more than one
  page or as a contradiction, above a confidence floor. It is checked against
  the page's own text, and capped per run and per app.
- The measurements those ADRs rely on (axe, settle time, sideways scroll)
  still bound the scores they cover.
- The keep-or-revert decision of the UX loop (ADR 0020) is unchanged: no score
  here decides whether an edit is kept.

## Dogfood, 2026-11-21

The first run scored the Mushi console (desktop, 1440x900, the owner's
signed-in session, navigation only) and was compared page by page with the
hand-made scorecard. The numbers are in the PR, not here.

## Rejected

- **A new subsystem beside the UX tools.** The capture, the write guard, the
  cached profile, `ux_runs`/`ux_surfaces`, the upload bucket and ADR 0065's
  pattern keys already existed. The scorecard is a mode of them.
- **The model's own overall score.** Models cluster at 7–8. A page that lies
  about one status is not a 7.
- **One report per page or per issue.** The same scope banner on 45 pages
  would be 45 reports (ADR 0065's lesson).
- **Scoring in the edge function from a crawl.** An edge function cannot run a
  browser, and a crawl sees neither signed-in pages nor loading states.
- **Scoring from the screenshot alone.** Tab titles, raw values below the fold
  and text that changes while loading are invisible in one settled image.

## Consequences

- A run of N pages makes N + 1 model calls. A run of 60 pages on a standard
  route costs about as much as 60 report classifications with vision.
- The route rows for `ux-scorecard` (feature, tier standard, vision-capable
  models) must exist on kenji. Until they do, the baked standard list answers.
- A score depends on the model. The prompt version is stored with every page,
  so a trend across a prompt change says so.
- Scores of runs taken while an app was scoped differently (a different active
  app in the console) are not comparable page by page.

## 2026-11-30 corrections

The owner asked whether the score was sound. A check of one real run (37
phone screens of one app) found it was not. These rules now hold:

1. **Not measured is left out, never guessed.** A missing settle time used
   to mean "did not settle": the model was told so and speed was capped at 4,
   so every phone screenshot was capped at 7 of 10. Now a missing settle time
   caps nothing, the model is told "not measured", and speed is left out of
   the overall. A web page still loading after the 15 s wait records 15 s,
   so it is still capped. Accessibility counts only with an axe run or a
   screen hierarchy (controls or headings); from pixels alone its issues stay
   and its score is left out. Rubric version `ux-scorecard-2026-11-30.1`.
2. **Duplicates are set aside before any number.** The same picture, or the
   same visible text and controls, is one screen. The first by key is kept;
   the others show "same as" it and are not counted.
3. **The headline is a typical score**: the median, a whole number, with a
   count in three bands (needs work 4 or less, OK with problems 5–6, good 7
   or more). A one-decimal mean of 2-point verbal bands claimed precision the
   scores do not have.
4. **"Serious" means one thing everywhere**: high impact with the evidence
   seen on the screen. Every other problem is "other". The tile, the card and
   the panel count the same way.
5. **Causes.** "On many screens" counts causes on two or more distinct screens
   after duplicates; contradictions are their own count. The order to fix is
   serious first, then `causeRank` on distinct screens. "One fix lifts each of
   them" is gone (one perfect fix lifted 6 of 24 screens); the console says
   "seen on N screens". `counts.causes` is the true total, not the stored cap.
6. **Comparing checks.** A check is compared only with the latest earlier
   check of the same platform, viewport and rubric version (and model, when
   both pages say which), screen by screen on matching keys. A screen is
   better or worse only when it moved 2 points or more. There is no mean
   delta.
7. **Reliability without more calls.** The console sends each picture's hash
   (`shot_hash`), so an unchanged screen keeps its score from the cache
   (ADR 0072) instead of a second, different sample. The model that scored a
   page is kept with it. Scoring each page three times was rejected on cost.
8. **Old runs are read, not rewritten.** Stored rows are never updated. The
   console derives every number again from the stored per-dimension scores
   (`rescorePage`); a page without its facts shows its stored score with a
   note.

The rules live in `_shared/ux-scorecard.ts` (`countedDimensions`,
`applyFacts`, `rescorePage`, `typicalScore`) and
`_shared/ux-scorecard-stats.ts`, tested in `ux-scorecard.test.ts` and
`ux-scorecard-stats.test.ts`.

## 2026-12-02 corrections

The owner asked why so many Screens scores were low, and whether they were
accurate. The only check of Mushi's own console (21 Nov, 74 pages, rubric
`2026-11-21.2`) gave a typical 6, 11 pages at 4 or less, and 34 serious
causes. A sample of 24 findings (3 a dimension) read against the stored page
text and screenshots: 21 real, 3 not a problem (87.5%); 29 of 32 with 8 more
serious truthfulness findings. Every high-severity finding sampled was real.
The three false ones were density or taste calls of medium severity.

What made pages read lower than their evidence:

1. **A low number dragged the page with nothing behind it.** Half the overall
   was the lowest dimension, whatever backed it. Axe found no serious or
   critical problem on 72 of 74 pages, yet accessibility was the lowest
   dimension on 27. Now only an **anchored** dimension can drag
   (`anchoredDimensions`): a measured fact capped it (settle time, axe, a
   sideways scroll), or the page has a serious finding in it (high, evidence
   seen). Otherwise the overall is the mean of the counted dimensions. The
   floor is never above the mean. On the 21 Nov check the 11 pages at 4 stay
   at 4: each has a serious truthfulness or states finding.
2. **A "not a problem" mark did not lift the page.** It greyed the cause but
   the score kept it. Now the page is read again without the marked findings
   (`rescorePage`'s `notCounted`). The trend and the comparison with an
   earlier check use the scores without marks, so a mark never reads as the
   app getting better. Findings about Mushi's own sheet are dropped before
   scoring, not after.
3. **The same build scored differently.** Two checks of the-wanting-mind on
   one build (1 Dec) moved two of 25 screens by 2 or more (4 → 7); single
   dimensions moved up to 6. The cache never engaged: correction 7 of
   2026-11-30 was true only for `mushi-ux scorecard` and the MCP upload. The
   website check and `mushi-ux upload --score` sent no `shot_hash`. Both send
   it now (the website check hashes the stored picture; upload sends the same
   perceptual hash the CLI scorecard does). The website check's hash is of
   the picture's bytes (an edge function has no PNG decoder), so it hits only
   when the screenshot is byte-identical and the text matches: 9 of the 25
   twm pages in that pair. The two big moves (4 → 7, 4 → 6) had different
   bytes and would still be scored afresh. Pages with live text ("updated 2
   seconds ago") miss the cache too: the text is in the key on purpose.
4. **The rubric invited density calls.** Hierarchy listed "several stacked
   rows of controls, nested tab rows" as red flags; LLM usability reviews
   put most of their false positives on exactly these ("not prominent",
   "cognitive load"). The rubric now says a dense table, a metric row or a
   second tab row is not a problem by itself on any app (web or phone), every problem
   names what the user misses or gets wrong, and a correct value that could
   be labelled better is never high. Rubric version `ux-scorecard-2026-12-02.1`.
5. **Copy missed AI-sounding text.** The copy dimension now also flags
   generic, padded or AI-sounding text in the scored app (filler intros,
   inflated words in place of what a thing does, the same decoration on every
   heading or card, look-alike cards that say nothing specific), and only as a
   repeated pattern quoted from the page, never for one word. Rubric version
   `ux-scorecard-2026-12-02.2`; the version is in the verdict cache key
   (ADR 0072), so no `.1` verdict is reused.

Every rule above applies to every app and every capture (website check,
CLI, phone uploads): nothing is special to one project. Mushi's own console
was only the test case, and the sample's verdicts are not written anywhere;
a person records them as marks in the console.

Rejected: scoring every page three times and taking the median (triples the
cost; the cache answers the same-build case for free), and a 0–5 scale
(better agreement in the literature, but it breaks every stored score and
trend).

Sources: CheckEval, arXiv 2403.18771 (2025); Microsoft, "Measuring Quality
with LLM Judges" (2026-06-26); "Can GPT-4o Evaluate Usability Like Human
Experts?", arXiv 2506.16345 (June 2025); UICrit, arXiv 2407.08850 (2024);
grading-scale study, arXiv 2601.03444 (January 2026).

## 2026-12-22 amendment: does a public page look plain?

The owner pointed at three public pages of one app (pricing, a template, a
category list) and called them flat and plain. The scorecard had given each of
them 8 of 10 on 2026-12-16. It was right by its own rubric: the pages are
clear, true and quick. None of the eight dimensions asks whether a visitor has
anything to look at, and the taste filter drops the finding when a model
offers it.

What changed:

1. **One more question, `look`, on public pages only.** It asks for signs a
   person can point at: no picture or real screen, the same box repeated, one
   text size, nothing standing out, long text, large empty areas. The answer is
   yes or no, the signs with where each one is, and the one change that would
   help most. "Plain" with fewer than two located signs counts as no answer. A
   page with a real picture and a plain part reads "not plain".
2. **Public is a fact, not a guess.** The page was opened with no account (the
   run's `has_account` is false, or it is a website check, or the CLI opened it
   without a profile) and its address is not a sign-in page. A run that does
   not say is not asked. Some of these pages are still tools, forms, legal
   text, help articles or how-to guides, which may be plain; the model says so
   and there is no answer.
3. **It has its own version** (`UX_LOOK_VERSION`), in a public page's cache key
   only. The rubric version did not move, so signed-in pages keep their
   prompt, their cached scores and their trend. Each public page is scored
   once more the next time it is checked.
4. **It is stored in `ux_surfaces.scorecard.look`** and shown as one line under
   the page's score. The signs and the change open under it. No migration.

What it doesn't do:

- It never enters a score. The eight dimensions, the anchors, the overall and
  the taste filter for issues are as they were.
- It files no report and joins no root cause.
- It sees the first screen only, because that is the picture a check takes. A
  plain section further down is not noticed.
- It is not asked on a signed-in page, a phone app's screen or a fix's branch
  capture.

Not proven: the question is asked in the same model call as the scores. Code
keeps it out of the overall, but only paid runs can show whether being asked it
moves the model's eight numbers on public pages. Until then, read a small move
on a public page across 2026-12-22 as review noise.

Rejected: a ninth dimension (it would change every overall and trend), a second
model call for the look (twice the price of a page), and a full-page picture
for public pages in this change (it changes what the eight scores see).
