# The experience promise

Source: https://kensaur.us/mushi-mushi/docs/concepts/experience-promise

---
title: The experience promise
description: The one sentence Mushi Mushi is built on, the seven promises behind it, and how a broken moment gets back to working.
---

# The experience promise

Your users don't report "TypeError at line 40". They report "I tapped Save and
nothing happened". Mushi Mushi is built around that moment: what the person
meant to do, and what got in the way.

  **Never take the user's flow away from their intent. When it happens, make it
  visible and recoverable.**

The sentence applies twice. Mushi Mushi uses it to judge the bugs in the app
you built, and we use it to judge Mushi Mushi itself: the widget, the console,
the CLI, MCP and every message a reporter gets.

## The seven promises

| # | Promise | In plain words | What it means for a bug in your app |
| --- | --- | --- | --- |
| **N1** | Intent first | Start from what the person was trying to do, in their words | The diagnosis records the goal ("save the expense") beside the stack trace |
| **N2** | Keep the time span | A visible sign within 100 ms of any action, progress past 1 s, and nothing typed or chosen is lost | A silent button, an endless spinner or a lost draft counts as a bug, even with no error |
| **N3** | Tools disappear, seams show, breakage hands control back | Normally nobody thinks about the tool. When it breaks, it says what happened and the next step | An error with no way forward is weighted above one with a retry button |
| **N4** | Displays agree with each other and with reality | One number, one source. "Done" or "fixed" appears only once it is true | A "Saved" message over a failed write is its own kind of bug |
| **N5** | Respect body and habit | Easy to reach, read and press, on a phone and with assistive tech. Learned spots don't move without notice | Low contrast, clipped text and a moved button are real breakage |
| **N6** | Others stay visible and undoable | Whatever an AI, an automation or another person did can be seen, explained and undone | Every AI fix is a pull request you can read. A risky one waits for a person to read the diff |
| **N7** | Join what the user felt with what the system saw | A diagnosis carries both the person's report and the logs, traces and code | You see "they tapped Save" next to "the write returned 500" |

## Flow, breakdown, repair

A tool goes unnoticed while it works. It shows itself the moment it breaks, so
that is the moment to design for.

```mermaid
flowchart LR
  A["In flow<br/>doing what they meant to do"] --> B["Breakdown<br/>something stops them"]
  B --> C["Visible<br/>they can see what happened"]
  C --> D["Repair<br/>retry, undo, a guided step or a fix"]
  D --> A
```

**Who repairs it, best first:**

1. **Prevent it.** Types, lint rules and contracts catch it before anyone meets it.
2. **The person fixes it in place.** Undo, retry, correct the input.
3. **The app guides them.** "This moved to the top right." "Changed on another device: which one do you keep?"
4. **A fallback keeps them going.** Save offline, finish in the background.
5. **The system fixes it and says so.**
6. **You, or an AI agent, fix the code later,** and the reporter is told what happened.
7. **It can't be fixed:** say so honestly and show where to get help.

An AI fix pull request is the most impressive path, and also the slowest one
from the person's side, so the app-side repairs (2 to 5) matter too.

## Live, then Confirmed

A reporter never hears "fixed" before the fix is confirmed. Their own "it works" is the confirmation.

| Moment | What the reporter hears |
| --- | --- |
| The fix is merged | "We merged a fix for your report. We'll tell you once it's in the app." |
| Mushi Mushi sees a production deploy that contains the fix, or for a phone app [an update that does](/integrations/ops-hub#tell-reporters-when-a-phone-update-is-out) | "A fix is now in the app — does it work for you?" |
| Someone on your team closes it as fixed | "The developer made a fix for your report. Does it work for you now?" (or "We merged a fix" while a Mushi Mushi fix is not live yet) |
| The reporter says it works | "Confirmed fixed" in their list of reports |
| No deploy signal 7 days after the merge | "A fix was merged 7 days ago. Does it work for you now?" |
| Another change fixed it | The report links to that change |

Inside the console the words are stricter. A bug whose fix is done reads **Live**. It reads
**Confirmed** only when the fix is proved to work: the reporter says it works, the check
that found it passes again, an acceptance check made from the report passes in production,
or (for a bug with a signal that can stop) Sentry stays quiet for 72 hours
and somebody has used the app since the fix. The console
never says "Fixed" about a bug. See [Evidence, not confidence](/concepts/evidence-not-confidence#live-is-not-confirmed).

The **Promise health** section of [Triage grading](/admin/judge#promise-health) shows, for
each of the seven promises, the numbers that check it and whether each was measured lately.
A number nothing computes yet is listed as planned and never counted.

## Five ways of working

The promises say what to protect. These say how.

| Method | The question it answers |
| --- | --- |
| **Repair** | When it breaks, who notices, who fixes it, and by which path? |
| **Many actors** | Where do the user, you, the AI, CI and review disagree? |
| **Inference** | How far can a diagnosis be trusted, and what test would prove it wrong? |
| **Oversight** | As AI does more, how do you keep your own judgement? |
| **Values** | Beyond not breaking: how should the moment feel, and who does the design assume? |

## Read next

- [How an experience broke](/concepts/how-it-broke): the kinds of breakdown, in plain words.
- [Evidence, not confidence](/concepts/evidence-not-confidence): how sure a diagnosis is, and why you never see a model's own percentage.
- [Classification pipeline](/concepts/classification): where the breakdown is worked out.
