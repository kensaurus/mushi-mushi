<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# How an experience breaks (EBT v1)

The Experience Breakdown Taxonomy names *how* a person's flow broke, as opposed to which code
threw. It sits beside a report's `category` and `severity` and never replaces them
([ADR 0131](../adr/0131-the-experience-promise-and-seven-promises.md)). The codes are for code,
prompts and tools; people see the plain label.

## The codes

| Family | Code | Plain label (what the console shows) | One line |
|---|---|---|---|
| **T** Time | `ack` | Nothing happened | The person acted and got no sign it was received. |
| | `wait` | Kept waiting | A sign came, but the wait was long or showed no progress. |
| | `con` | Lost my place | Context before saving was lost: typing, scroll, filters, selection, session. |
| **R** Reality | `reg` | It went back | Something saved or sent later shows old, disappears, or differs between devices. |
| | `dup` | It happened twice | One intended action took effect more than once. |
| | `exp` | Not what I expected | There was a response, but the result, destination or side effect was not what the person expected. |
| | `mis` | Numbers don't agree | A number, status or success message contradicts another screen or reality, including "shown as done but actually failed" and false status words. |
| **F** Failure | `dead` | Stuck, no way forward | After a failure there is no next step at all. |
| | `void` | Empty, no idea why | An empty, zero or missing state whose meaning the person cannot tell. |
| **W** World | `lang` | Doesn't speak my language | Words, units, formats, structure or culture do not match the person's world: raw keys, internal ids, jargon, wrong language. |
| **B** Body | `hab` | Moved what I knew | A change broke something the person had learned to do. |
| | `body` | Hard to use | Hard to press, see, reach or read: size, contrast, clipping, overflow, keyboard or screen-reader access, layout shift. |
| **O** Others | `other` | Something acted behind my back | An AI, an automation or another person acted without visibility or a way to undo. |
| — | `none` | No experience impact | Type clean-ups, dependency bumps, test or verification reports. |

## Decision order

Ask in this order. The first "yes" is the primary code, the second "yes" (if any) the secondary.

```
Q0  Did it affect anyone's experience at all?                       no  -> none
Q1  Was there any visible sign the action was received?            no  -> ack
Q2  A sign came, but the wait was long or showed no progress?      yes -> wait
Q3  Did a number, status or success message contradict another
    screen or reality?                                             yes -> mis
Q4  Was something lost?        before saving -> con ; after saving -> reg
Q5  Did one intended action take effect more than once?            yes -> dup
Q6  After a failure, was there no next step at all?                yes -> dead
Q7  Was an empty / zero / missing state impossible to interpret?   yes -> void
Q8  Did words, units, formats, structure or culture not fit?       yes -> lang
Q9  Did a change break a learned habit?                            yes -> hab
Q10 Was the cause physical difficulty (size, contrast, reach,
    overflow, access)?                                             yes -> body
Q11 Did an AI, automation or other person act unseen or
    without undo?                                                  yes -> other
Q12 Did the result, destination or side effect differ from
    what was expected?                                             yes -> exp
```

`mis` comes early because a false "done" misleads a person before any data loss shows. `exp` comes
last because almost everything is "not what I expected" in a loose sense; it is for what no more
specific code fits.

## Border rules

- **R1.** If a workaround exists (another action reaches the goal), it is not `dead`.
- **R2.** If a status word (running, not checked, can't send, all OK) is false, `mis` is primary,
  even if it also looks like waiting, emptiness or failure.
- **R3.** A feature missing in only one language or locale: primary `void`, secondary `lang`.
- **R4.** If layout stops the person going on (a hidden Next button), primary `dead`, secondary
  `body`. If it is only hard to press, `body`.
- **R5.** An error the person can act on (retry, sign in, fix the input, a link elsewhere) is not
  `dead`; if its result surprised them it is `exp`. `dead` is only "nothing on screen moves me
  forward". *Added 2026-12-08: `dead` vs `exp` was the pair raters split on most.*
- "Shown as saved but not actually saved": primary `mis`, secondary `reg`.
- Missing translation or raw i18n keys: `lang`. Clipped or overflowing text: `body`.
- Developer-facing problems (CLI, CI, SDK, console) are experiences too: classify them the same way.

The prompts carry R1–R5 as `EB_BORDER_RULES` (`_shared/experience-breakdown.ts`), pinned to this
section by sha256: change both together.

R1 is also checked in code after Stage 1 (`_shared/first-read-rules.ts`): a `dead` first read whose
person could still reach the goal another way (`eb_workaround`) becomes its secondary code, or `exp`
(review r7 S4, lead, on the owner's delegation).

## Examples

Synthetic, but each mirrors a real pattern. Prototypes first, then borders.

| Code | Prototypes | Border cases |
|---|---|---|
| `ack` | Tapping Delete shows nothing, no confirmation, no undo. A purchase fails with no sound, toast or change. Repeated taps on one button (rage clicks). | Sign came but slow → `wait`. Taps ran twice → `dup` primary, `ack` secondary. |
| `wait` | An account page stays blank for 5 s. "Counting your bookings…" for over a minute. Live results trail by 2 s. | Spins forever with no way out → `wait`, secondary `dead`. Raw translation keys while loading → `lang`, secondary `wait`. |
| `con` | Reporting from the help page records the help page, not the broken one. Going back clears a half-filled form. The same onboarding question is asked three times. | Saved data came back old → `reg`. A link to app B opens app A instead → `exp`, secondary `con`. |
| `reg` | A deleted key stays in the list until reload. Saved highlights vanish together. A vote looks saved, then disappears. | It said "saved" but never saved → `mis`, secondary `reg`. Unsaved typing lost → `con`. |
| `dup` | "Load more" twice lists the same items twice. A failed save of a customer id creates a second billing customer. A double charge. | Rage taps caused it → `dup`, secondary `ack`. One notification shown many times, one real event → `mis`. |
| `exp` | "Ask for changes" closes the PR and starts over. A beginner gets advanced content. A goal chosen in onboarding is ignored by recommendations. | Wording caused the wrong expectation → `lang`, secondary `exp`. It used to behave differently → `hab`. |
| `mis` | One page says 51 CI failures, the truth is 24. "All OK" beside a warning badge "5". The widget says "Sent" when the send was blocked. "All runs OK" when zero runs happened. | The data itself is old or gone → `reg`. The display is right but the result surprised → `exp`. |
| `dead` | Settings won't save and the error appears in a far-off banner only. A whole page crashes on a reference error. A conflict error that only says "refresh". | A workaround exists → not `dead` (R1). Empty with no hint → `void`. Endless wait → `wait`. |
| `void` | A schedule shows empty while posts are scheduled. Every cover reads "no image". A total-uses field shows nothing. | "0" was shown and believed → `mis`, secondary `void`. An error blocks progress → `dead`. |
| `lang` | A greeting illustrated with the wrong culture's gesture. Local time labelled with the wrong time zone. A chart legend left in English on a translated page. | Wording caused a wrong expectation → `lang`, secondary `exp`. Text too small → `body`. |
| `hab` | Help text still names a page that was renamed. A button moved in an update and people click the old spot. | Hard to use from day one → `body` or `lang`. A rename made it unreadable → `lang`, secondary `hab`. |
| `body` | Text below 4.5:1 contrast. A heading cut off at 390 px. A 24 px icon-only button. A list not reachable by keyboard. | The broken layout made someone misread → `mis` or `lang`. Found by an automated screen check → still `body`; the reporter kind says `machine`. |
| `other` | After merge, the deploy check and the reporter notice silently never ran. A backup key does not take over and says nothing. Unapproved generated tests run on a schedule. | The actor is visible but the outcome surprised → `exp`. Automation ran twice → `dup`. |
| `none` | A typing clean-up. A dependency bump. A test or verification report. | Works as specified but people struggle → `exp` or `lang`. A vulnerable dependency caused real harm → the code for that harm. |

## Signals: a code by fixed rule, no model

A Signal (a machine guess, ADR 0075 §7) gets its code at intake from a fixed rule, never a model
(`breakdownForSignal` in `_shared/experience-breakdown.ts`). No rule, no code: it waits for a person.

| Signal | Code |
|---|---|
| Rage or dead clicks and taps | `ack` |
| Slow interaction or page (INP, LCP, TTFB, long task) | `wait` |
| Layout shift (CLS) | `body` |
| Code-audit finding, by its rule's fixed category (`audit-taxonomy.ts`): | |
| · `control-does-nothing` | `ack` |
| · `loading-state` (blank or stuck loading; a rule naming a false empty gets no code) | `wait` |
| · `wrong-number` (a rule about a plural gets `lang`) | `mis` |
| · `stale-state`, only when the rule's name says stale | `reg` |
| · `untranslated` | `lang` |
| · `contrast`, `overflow`, `control-hard-to-use`, `a11y-name`, `a11y-loading-silent`, `hydration-shift`, `reduced-motion` | `body` |
| · `error-state`, `offline-state`, `date-time`, `other` (each mixes several breakdowns) | none |

Mushi Mushi's own check findings (the security check, security advisories, library updates) get
`none` by fixed rule when they are filed: they describe the code, not a moment someone lived through
(`breakdownForCheckFinding`; delegated decision D18). An AI scan finding gets no rule, because it can
describe a real flow break.

When a person promotes a Signal its code is kept, and Stage 2 may then replace it with a better
one from the fuller evidence it reads; that refinement is intended, and is kept as a relabel.

## Side axes (optional, for ranking)

- **Journey stage:** `intend` (find what to do) · `act` · `await` · `verify` (check the result) · `recover` · `return` (come back later or on another device).
- **Reversibility:** `0` undo in place · `1` recoverable with effort (support, manual repair) · `2` irreversible (money, lost data, sent externally, trust).
- **Harmed:** any of `money`, `data`, `time`, `trust`, `privacy`, `access`.
- **Relation to the tool:** `embodiment` (typing, camera: should be transparent) · `hermeneutic` (dashboards, totals: must read true) · `alterity` (an AI or agent: must explain and be undoable) · `background` (sync, backups: quiet until something is wrong).
- **Reporter kind** (`reports.reporter_kind`, set on insert): `end_user` · `operator` (the app's own team) · `tester` (a paid tester, Mushi Bounties: `reports.tester_id`; owner's console audit, 2026-12-16) · `agent` · `machine`. Counts are always split by it: an operator's or agent's audit, or a paid tester's report, is not a user's pain.

## Layer trace

A diagnosis follows the breakdown down the stack (frontend → API → backend → database →
infrastructure). Each layer's hypothesis must say what it predicts and how to test it, and the
test must be one that could prove it wrong. A hypothesis with no such test stays a guess (E0),
whatever a model says about it. Its standing is an evidence level ([confidence.md](confidence.md)),
never a number.

```json
{ "layer": "db", "hypothesis": "reads hit a replica that lags the write",
  "evidence": ["GET /expenses returned the old list 200 ms after the POST"],
  "predicts": "reading from the primary returns the new row; the replica does not",
  "test": "run the same query on primary and replica right after a save",
  "test_result": null, "level": "E1", "falsifying_test": true }
```

`level` is how much was actually seen (here one kind of sign: the network log). `falsifying_test`
says whether `test` could prove the hypothesis wrong; with `false`, the hypothesis stays at E0. The
stored trace still keeps the model's own number per hypothesis, capped when there is no test, for
calibration only: it is never shown and ranks nothing (ADR 0133, ADR 0134).

For `reg`, `dup` and `wait`, at least one hypothesis sits below the frontend: these are usually
caused by caching, replicas, missing idempotency or slow queries, not by the button.

## Mapping to `category`

| category | Usual codes |
|---|---|
| bug | `reg` `dup` `dead` `ack` `con` |
| slow | `wait` `ack` |
| visual | `body` `exp` |
| confusing | `lang` `exp` `void` `hab` `mis` |
| other | `other` `none`, any |

## Priority is an action, not a score

How soon a breakdown gets fixed is an action chosen from the breakdown and what it touches, never
a number worked out from it ([ADR 0133](../adr/0133-every-judgement-shows-likelihood-evidence-and-action-apart.md),
[confidence.md](confidence.md)). The stored severity stays beside it for reference and is never
replaced.

- A display that lies (`mis`) is "fix now": it hides every other bug.
- `reg` and `dup` that touch money or data are at least "fix next", whatever their likelihood: a
  lost save or a double charge is the tail, and averages hide tails.
- Everything else waits its turn by how many people it reached; severity only breaks ties (Fix
  first, ADR [0139](../adr/0139-fixed-means-confirmed.md)).

A numeric "severity hint" (code × reversibility × harm, cut into critical to low) stood here until
2026-12-09. It was retired with the owner's review: it was a score dressed as a priority.
