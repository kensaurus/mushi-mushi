# AI features and their limits

Source: https://kensaur.us/mushi-mushi/docs/security/ai-features

---
title: AI features and their limits
description: What each Mushi Mushi AI feature reads and produces, who decides, what it gets wrong, and how you can tell that AI was involved.
---

# AI features and their limits

Mushi Mushi uses AI to sort bug reports, explain them and propose fixes. **It can
be wrong.** Read a diagnosis before you act on it, and review a fix before you
merge it.

## What the AI does

| Feature | What it reads | What it produces | Who decides |
| --- | --- | --- | --- |
| Diagnosis | The report, its logs and screenshot, and parts of your code | Category, severity, a summary and a likely cause | You. It is a suggestion |
| Duplicates | A numeric fingerprint of each report | Groups of similar reports | You |
| Fixes | The report, the diagnosis and your code | A pull request | You, or a merge rule you turned on. Automatic merging is off by default |
| Pull request review | The changes and the original report | Merge, fix first or hold, with reasons | You |
| In-app assistant, if an app turns it on | The question, the page the person is on and the app's own help text | An answer | The person reading it |
| Voice reports, if you turn them on | A voice clip | A transcript and a report | You |
| Release notes | Summaries of fixed reports | A draft | You publish it |

## Known limits

- It can misread a report, name the wrong cause or file, or write a fix that does
  not work.
- It judges severity from what the report says. A short report gets a thin
  diagnosis.
- Report text comes from strangers and can be written to trick an AI. We fence it
  off as data and test against known attacks, but no fence is perfect
  ([prompt-injection defence](/security/prompt-injection)).
- Merges you make directly in GitHub do not pass through Mushi Mushi's checks.

## What it must not be used for

The AI is for finding and fixing defects in software. It must not be used to
hire, rate, pay or monitor people. See [Terms, section 9a](/legal/terms#9a-what-the-ai-is-for).
It never decides a Bounties tester's points, reputation or payout.

## How you can tell

- Pull requests Mushi Mushi opens carry the `ai-generated` label and start with a
  line that says so.
- The in-app assistant says that it is an AI.

## Where the data goes

The AI providers, what each one receives and how long it keeps it are on the
[sub-processor page](/legal/subprocessors) and in the
[Privacy Policy](/legal/privacy#5-sub-processors).

**Last reviewed:** 2026-12-07.
