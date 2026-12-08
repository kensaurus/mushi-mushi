# EBT v1 classification rubric (for model raters)

<!-- Source of truth for the codes: docs/experience/breakdowns.md. Keep the two in step. -->

You are one of several independent raters. Classify each bug report summary by **how the user's experience broke**, using the Experience Breakdown Taxonomy (EBT). Judge from the summary text only.

## Codes

| code | name | one line |
|---|---|---|
| ack | Unacknowledged | The user acted and got no perceivable sign that the action was received |
| wait | Broken wait | A sign came, but the wait was long or had no visible progress |
| con | Lost context | Context before commit was lost (input in progress, scroll position, filters, selection, session) |
| reg | Reality regression | Data the user committed (saved, sent) later shows old, disappears, or differs across devices |
| dup | Duplicate effect | One intended action took effect more than once |
| exp | Expectation mismatch | There was a response, but the result, destination or side effect differed from what the user expected |
| mis | Misleading readout | A displayed number, status or success message contradicts another screen or reality (includes "shown as success but actually failed", and status labels such as running / not checked / can't send that are false) |
| dead | Dead end | After a failure, the user has no next step at all |
| void | Unframed absence | An empty / zero / missing state whose meaning the user cannot understand |
| lang | Lifeworld mismatch | Words, units, formats, structure or culture do not match the user's world (raw keys, internal IDs, wrong language, jargon, information structure) |
| hab | Broken habit | A change broke something the user had learned to do |
| body | Bodily friction | Hard to press, see, reach or read: target size, contrast, clipping, overflow, keyboard or screen-reader access, layout shift |
| other | Opaque other | An AI, automation or another user acted without visibility or a way to undo |
| none | No experiential breakdown | No user impact: type-safety cleanups, dependency updates, test or verification reports |

## Decision order

Apply the questions in this order. The first "yes" is the **primary** code; the second "yes", if any, is the **secondary** code.

```
Q0  Did it affect the user's experience at all?            no  -> none
Q1  Was there any perceivable acknowledgement of the action? no -> ack
Q2  Acknowledged, but the wait was long / had no progress?   yes -> wait
Q3  Did a displayed number, status or success message contradict another screen or reality?  yes -> mis
Q4  Was something lost?  before commit -> con ; after commit -> reg
Q5  Did one intended action take effect more than once?      yes -> dup
Q6  After a failure, was there no next step at all?          yes -> dead
Q7  Was an empty / zero / missing state uninterpretable?     yes -> void
Q8  Did words, units, formats, structure or culture not fit the user's world?  yes -> lang
Q9  Did a change break a learned habit?                      yes -> hab
Q10 Was the cause physical difficulty (size, contrast, reach, overflow, access)?  yes -> body
Q11 Did an AI, automation or other user act invisibly or without undo?  yes -> other
Q12 Did the result, destination or side effect differ from what was expected?  yes -> exp
```

## Rules for borderline cases

- R1: If a workaround exists (another action reaches the goal), it is not `dead`.
- R2: If a status label (running, not checked, can't send, all OK) is false, use `mis` as primary, even if it also looks like waiting, emptiness or failure.
- R3: If a feature is missing only in one locale, primary `void`, secondary `lang`.
- R4: If layout prevents the user from going on (a hidden "Next" button), primary `dead`, secondary `body`. If it is only hard to press, `body`.
- R5: An error the user can act on (retry, sign in, fix the input, a link elsewhere) is not `dead`; if its result surprised them it is `exp`. `dead` is only "nothing on screen moves me forward".
- "Shown as saved but actually not saved" is primary `mis`, secondary `reg`.
- Missing translation or raw i18n keys are `lang`. Clipped or overflowing text is `body`.
- Developer-facing issues (CLI, CI, SDK) can still be experiential for the developer: classify them the same way.

## Output

Return **only** this JSON, with one entry per item, in the item order you were given:

```json
{"labels":[{"no":1,"primary":"mis","secondary":"reg","confidence":0.8}, ...]}
```

- `primary`: one code from the table. `secondary`: one code or null.
- `confidence`: 0.0 to 1.0.
- No explanations, no other text.
