<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# The experience promise

> **Never take the user's flow away from their intent. When it happens, make it visible and
> recoverable.**

This is how Mushi Mushi is built, its north star ([ADR 0131](../adr/0131-the-experience-promise-and-seven-promises.md)).
It applies twice: to the apps our users build (what the pipeline diagnoses and fixes), and to
Mushi itself (the console, the widget, the CLI, MCP, and every message a reporter gets). The
product sentence in [VISION §1.3](../VISION.md) says what we sell; this says how we build it.

Public, reader-facing versions: [The experience promise](https://kensaur.us/mushi-mushi/docs/concepts/experience-promise),
[How an experience broke](https://kensaur.us/mushi-mushi/docs/concepts/how-it-broke) and
[Evidence, not confidence](https://kensaur.us/mushi-mushi/docs/concepts/evidence-not-confidence)
(sources in [`apps/docs/content/concepts/`](../../apps/docs/content/concepts/)). Change them with this folder.

| File | What it holds |
|---|---|
| [promise-map.md](promise-map.md) | Each promise → its rule, check and metric, the ADRs and files that enforce it, and the gaps. Checked by `pnpm check:promise-map`. |
| [breakdowns.md](breakdowns.md) | How an experience breaks: the 13 codes, the decision order, border rules, examples. |
| [repair.md](repair.md) | How it gets repaired: who noticed, who fixed it, which path, and what the person is told. |
| [experience-contract.md](experience-contract.md) | A template for promising one user action in a host app, layer by layer. |
| [confidence.md](confidence.md) | How sure, how much evidence, what to do: the three fields every judgement keeps apart, the E0–E4 evidence ladder, and what may be shown as a number. |
| [delegated-decisions.md](delegated-decisions.md) | The calls the lead made on the owner's delegation, each with why and the evidence, for the owner to confirm or change. |
| [validation.md](validation.md) | How reliably the taxonomy is applied (multi-model agreement), and how to re-run it. |

## The seven promises

**N1. Intent first.** Every screen, diagnosis and fix starts from what the person was trying to
do, in their words. A report without an intent is a report we have not understood yet.

**N2. Keep the time span.** A visible sign within 100 ms of any action. Progress, or an honest
"this takes a while, we'll tell you", past 1 s. Nothing the person typed, chose or scrolled to is
lost by a reload, a timeout or a sign-in.

**N3. Tools disappear; useful seams show; breakage hands control back.** Normally nobody should
think about Mushi. The seams people judge by stay visible: syncing, last checked at, how sure the
AI is, offline. When something breaks, it says what happened and the next step, and offers the
fix the person can do themselves first.

**N4. Displays agree with each other and with reality.** A number comes from one source and reads
the same on every page. "Done", "sent", "fixed" and "OK" appear only once they are true. Words are
the user's, not the schema's.

**N5. Respect body and habit.** Easy to reach, read and press, on a phone and with assistive
tech. What a hand has learned (where a button is, what a shortcut does) does not move without
notice.

**N6. Others stay visible, undoable, and people keep their judgement.** Whatever an AI, an
automation or another person did can be seen, explained and undone. As AI does more, the design
keeps the person's review real, not a rubber stamp.

**N7. Join what the user felt with what the system saw.** A diagnosis carries both the
first-person evidence (the report, the screenshot, the chosen "what happened") and the system
evidence (logs, traces, code), and links them.

## Five method layers

The promises say what to protect. These say how, so new work picks a method instead of
inventing one.

| Layer | Question it answers | Used in |
|---|---|---|
| **Repair** | When it breaks, who notices, who fixes it, by which path? Prefer the fix the person can make in place. | [repair.md](repair.md) |
| **Many actors** | Where do the user, the owner, the AI, CI and review disagree? A disagreement hidden in code comes out as a number that disagrees on screen. | `bug-state.ts`, `fix_decisions` |
| **Inference** | How far can a diagnosis be trusted? Each hypothesis says what it predicts and the test that would disprove it. | the layer trace in [breakdowns.md](breakdowns.md#layer-trace) |
| **Oversight** | As AI does more, how do people keep their judgement? Measure the review, and require it where the stakes are high. | ADR 0124, [ADR 0132](../adr/0132-high-risk-fixes-need-a-person-to-read-the-diff.md) |
| **Values** | Beyond not breaking: how should the end feel, whose values are at stake, and who does the design assume? | [experience-contract.md](experience-contract.md) |

## Rules for using the framework

- Plain words outside this folder. The UI says "Nothing happened", not `ack`, and never names a
  philosopher (ADR 0084).
- No promise without a check. Every promise has a rule in code, a check a person or model runs, or
  a metric; `check:promise-map` enforces it.
- Seven promises, five layers, no more. Adding one needs real breakage the current set cannot
  explain.
- The taxonomy classifies *cues* of a broken experience (a report, a signal, a trace), not the
  experience itself. It is a tool for routing and fixing, not a verdict on what a person felt.
- Rules bind Mushi and its AI, not the people using it. We never make a reporter pick a code.

## Why it is shaped this way

The framework comes from phenomenology and the HCI work built on it. Heidegger's broken hammer:
a tool goes unnoticed while it works and suddenly shows itself when it breaks, so breakdown is
the moment to design for (N3). Husserl: experience is always directed at something (N1) and
stretches across time, holding the just-past and expecting what comes next (N2). Ihde: we read
the world *through* displays, so a display that misleads breaks judgement itself (N4).
Merleau-Ponty: skills live in the body (N5). Bainbridge's ironies of automation: the more we
automate, the harder the remaining human job and the weaker the human check (N6). Varela: join
first-person reports with third-person data (N7). Conversation analysis on repair, activity
theory, abduction, prototype theory, seamful design and value-sensitive design supply the
methods. The full plan, with its sources, stays with the owner because it quotes private reports.
