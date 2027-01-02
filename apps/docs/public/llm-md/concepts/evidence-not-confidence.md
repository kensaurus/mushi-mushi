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

  **Not on for every app.** The bug page works out the evidence step from each
  report on every app. Storing it with the diagnosis, so lists can show it too,
  is on only for apps run by the Mushi Mushi team. There is no date for other
  apps.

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
| E4 | Confirmed live | The fix is live and proved to work: see below |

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

## Live is not Confirmed

A bug whose fix is done reads **Live** in the console. It reads **Confirmed**, and its
evidence reaches E4, only when one of these happened after the fix went live:

| Route | What happened | For |
| --- | --- | --- |
| A person | The reporter tapped "it works" in your app, or someone on your team confirmed it | Every kind of bug |
| The check | The check that found it ran again and passed | Check findings |
| An acceptance check | A QA story made from the report, run by a cloud runner against your deployed site (never localhost), passed after the fix's first production deploy, and no run failed since | Every kind of bug |
| A quiet signal | Sentry has not seen the bug's linked issues for 72 hours since the fix went live, and somebody used the app after it. Silence from an app nobody opened proves nothing | Bugs with a signal that can stop |

- A check that passed before the fix was live proves nothing about the fix.
- A reopen, or a reporter saying "not fixed", beats every automatic route. Only a person can
  confirm such a bug.
- A kind of bug with no signal that can stop (wrong wording, an empty page, something hard
  to use, a moved control) never reaches E4 by waiting. Only a person or an acceptance check
  confirms it.

So the console never says "Fixed" about a bug. See
[Live and Confirmed](/admin/reports#live-and-confirmed) for where the two words show, and
[From a fix to Confirmed](/quickstart/live-to-confirmed) for the steps.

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
