# Evidence, not confidence

Source: https://kensaur.us/mushi-mushi/docs/concepts/evidence-not-confidence

---
title: Evidence, not confidence
description: How Mushi Mushi says how sure a diagnosis is, the five-step evidence ladder, and why you never see a model's own confidence as a number.
---

# Evidence, not confidence

"95% confident" from a model reading one sentence is not the same as "95%"
after the bug was reproduced. Mushi Mushi keeps three things apart for every
judgement, so a guess never looks like a fact.

| Question | Shown as |
| --- | --- |
| **How likely is it true?** | A word, and only once it has been checked against outcomes: almost certain · likely · more likely than not · unlikely · very unlikely |
| **How much did we actually see?** | A step on the evidence ladder below |
| **What should happen now?** | The button the console offers |

  **Rolling out.** The evidence step is recorded today for apps whose owner
  chose "Get Mushi changes first" in the console. Other apps get it once the
  rollout reaches everyone.

## The evidence ladder

  
    Five steps of evidence, rising from Guess to Confirmed live
    
      
      
      
      
      
    
    
      E0
      E1
      E2
      E3
      E4
      Guess
      One sign
      Two kinds agree
      Reproduced
      Confirmed live
    
  

| Step | Name | What it takes |
| --- | --- | --- |
| E0 | Guess | A model read the words, nothing else |
| E1 | One sign | One kind of evidence: the report, or a screenshot, or a log |
| E2 | Two kinds of evidence agree | Two *different* kinds point the same way. Two reports are still one kind |
| E3 | Reproduced | A test or an agent actually reproduced it |
| E4 | Confirmed live | A production deploy contains the fix, and the signal stopped |

**The three kinds of evidence:**

| Kind | Examples |
| --- | --- |
| What a person said | The report text, the reporter's "What happened?" answer |
| What it looked like | A screenshot, a session replay |
| What the system recorded | Console and network errors, a Sentry event, a backend span, a database row |

**What doesn't count**, so the ladder can't be climbed with noise:

- Text a rule or a model wrote. Words count only when a person wrote them.
- A log that shows nothing wrong. A capture counts only with an error, a warning or a failed request (status 400 and up).
- A model saying its test "supports" the idea. "Reproduced" needs a test that actually ran.

When two kinds disagree, the step drops by one and the disagreement is kept.
The screen saying "Saved" while the log says the write failed is exactly how a
"Numbers don't agree" bug shows up.

## Why you never see a model's own percentage

  On 2026-12-08, 65% of Mushi Mushi's reports carried a model confidence of
  0.95 or more. Only 47% of their fix attempts shipped.

Models sound sure whether or not they are right. So a model's own number is
never shown. A probability appears only once it has been scored against real
outcomes, with at least about 30 labelled cases of that kind; until then you
see the evidence step alone.

| Checked probability | Word shown |
| --- | --- |
| 0.95 or more | almost certain |
| 0.80 to 0.95 | likely |
| 0.50 to 0.80 | more likely than not |
| 0.20 to 0.50 | unlikely |
| below 0.20 | very unlikely |

Example: *"Numbers don't agree. Likely, two kinds of evidence agree (report and
database log)."*

Rare and costly beats frequent and cheap. A lost save or a double charge that
touches money or data is at least "fix next", whatever its probability.

## Known, likely, predicted

| Status | Means | Comes from |
| --- | --- | --- |
| **Known** | A person experienced it | A report, a reporter's confirmation, a replay |
| **Likely** | Probably experienced, nobody said so | Signals such as rage clicks, slow interactions, retries |
| **Predicted** | Not experienced yet, but expected | A check, a lint rule, a contract the code breaks |

The strongest one ranks the item. "Likely but never known" is a finding of its
own: people are hitting something and not telling you.

"Zero reports" can mean nothing broke, or that nobody can report. Mushi Mushi's rule is to
say which: zero and measured, or not measured.

## Read next

- [How an experience broke](/concepts/how-it-broke): the labels these steps sit behind.
- [The experience promise](/concepts/experience-promise): the sentence all of this serves.
