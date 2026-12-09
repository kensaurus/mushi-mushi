# How an experience broke

Source: https://kensaur.us/mushi-mushi/docs/concepts/how-it-broke

---
title: How an experience broke
description: The kinds of breakdown Mushi Mushi names for each bug, in plain words with one example each, and the optional "What happened?" question.
---

# How an experience broke

A stack trace says which code threw. It doesn't say what the person lost. Mushi
Mushi names that too: one plain label per report, next to its category and
severity, never instead of them.

  You see the plain label ("Nothing happened"). The short code (`ack`) is for
  prompts, tools and filters. Nobody is ever asked to pick one.

  **Early access.** Breakdown labels are on today only for apps run by the
  Mushi Mushi team (release flag `ebt_v1`): they lengthen every diagnosis,
  which costs AI calls. Other apps get them once the rollout reaches everyone.
  Until then, Home says "Not checked: breakdowns are off for this app."

## Where a breakdown comes from

Where breakdowns are on, nearly every report gets one, in one of these ways:

- **A first read** from the quick check (when an AI model ran it; a report the rules alone sorted gets none). It counts as at most one
  sign of evidence, and the full diagnosis may replace it.
- **The full diagnosis**, from the fuller evidence it reads.
- **A fixed rule, no model**, for machine signals (rage clicks, slow pages, layout shifts,
  code-audit findings) and for Mushi Mushi's own check findings (the security check, known
  holes in dependencies, library updates). A check finding describes the code, not a moment
  someone lived through, so it gets **No experience impact**.
- **A person**, with **Not how it broke?** on the bug page. A person's label is marked as theirs.

Home's [Where flow breaks](/admin/dashboard#where-flow-breaks) says how many of the last 7
days' reports have one, and [Fix first](/admin/reports#fix-first) on Bugs puts "Numbers
don't agree", and lost or doubled money or data, ahead of the rest.

## The kinds, by family

| Family | Plain label | Example | Code |
| --- | --- | --- | --- |
| **Time** | Nothing happened | Tapping Delete shows nothing: no confirmation, no undo | `ack` |
| | Kept waiting | "Counting your bookings…" for over a minute | `wait` |
| | Lost my place | Going back clears a half-filled form | `con` |
| **Reality** | It went back | A vote looks saved, then disappears after a reload | `reg` |
| | It happened twice | One tap on Pay, two charges | `dup` |
| | Not what I expected | "Ask for changes" closes the request and starts over | `exp` |
| | Numbers don't agree | The widget says "Sent" when the send was blocked | `mis` |
| **Failure** | Stuck, no way forward | Settings won't save, and the only error is in a far-off banner | `dead` |
| | Empty, no idea why | A schedule shows empty while posts are scheduled | `void` |
| **Words** | Doesn't speak my language | Raw keys like `settings.title` on a translated page | `lang` |
| **Body and habit** | Moved what I knew | An update moved a button and people click the old spot | `hab` |
| | Hard to use | A 24 px icon-only button, or a heading cut off at 390 px | `body` |
| **Others** | Something acted behind my back | An automation ran a job nobody approved, with no way to undo it | `other` |
| — | No experience impact | A dependency bump or a test report | `none` |

All examples are made up, but each follows a real pattern.

## Close calls

When two kinds fit, these decide:

1. **A false status wins.** "Saved" when nothing was saved is "Numbers don't agree" first, "It went back" second.
2. **A workaround means not stuck.** If another action still reaches the goal, it isn't "Stuck, no way forward".
3. **An error you can act on is not a dead end.** Retry, sign in, fix the input: if the result surprised them, it's "Not what I expected".
4. **Layout that blocks is stuck; layout that's awkward is hard to use.** A hidden Next button is "Stuck"; a tiny one is "Hard to use".
5. **Developer tools count.** A broken CLI, CI or SDK step is an experience too, and gets the same labels.

## The "What happened?" question

**New in the next web SDK release** (after `@mushi-mushi/web` 1.43.0). The
widget can ask one optional question when someone reports a problem. They
can skip it, and Send never waits for it. Only the chosen answer is sent.

| What the reporter taps | Points to |
| --- | --- |
| Nothing happens or it takes forever | Nothing happened, Kept waiting |
| Something disappeared, went back, or happened twice | Lost my place, It went back, It happened twice |
| Not what I expected | Not what I expected |
| Stuck after an error | Stuck, no way forward |
| I don't know what to do | Empty, no idea why · Doesn't speak my language · Moved what I knew |
| Something changed on its own | Something acted behind my back |
| The numbers or status don't add up | Numbers don't agree |

The answer is strong evidence for the diagnosis, never a label on its own. It
is the person's own word for what they meant and what went wrong, which no log
can give you.

To hide the question, set `feelingStep: false` in the widget config. To change
the wording, pass `feelingStep: { labels: { … } }`.

## How reliable is the labelling?

Before we adopted the labels, four AI models from four vendors labelled the
same 50 reports twice each. They agreed strongly (Fleiss κ 0.82 on the kinds,
0.83 on the families). Below the "Reproduced" level a label stays provisional,
and every relabel records who changed it and why.

## Read next

- [The experience promise](/concepts/experience-promise): why Mushi Mushi names breakdowns at all.
- [Evidence, not confidence](/concepts/evidence-not-confidence): how much evidence sits behind a label.
