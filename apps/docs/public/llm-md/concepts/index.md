# Concepts

Source: https://kensaur.us/mushi-mushi/docs/concepts

---
title: Concepts
description: Mushi Mushi's core ideas in one place. Capture, plain-English diagnosis, dedupe into one row, optional agent fixes, verification, and lessons it remembers.
---

# Concepts

A user runs into something broken. Mushi Mushi records it, tells you in plain English what went wrong, and gives your editor instructions for the fix.

The loop in plain terms:

1. **Capture**: users report what felt broken (by shaking the phone, tapping, or using the widget), and Mushi Mushi adds a screenshot and what they were doing.
2. **Plain read**: how serious it is, what kind of problem it is and the likely cause, in everyday English.
3. **Connect**: similar reports merge into one item, and the parts of the app that break most often stand out.
4. **Fix**: optionally, an AI agent drafts the fix as a pull request (a proposed code change); you merge it, edit it or ignore it.
5. **Verify**: an automated replay checks the fix before you ship it.
6. **Remember**: past fixes become rules your editor sees on the next pull request.

## Primary paths

- [Architecture](/concepts/architecture): the parts of Mushi Mushi and how data flows between them
- [How classification works](/concepts/classification): how a report is filtered, then sorted and explained, in two passes
- [How fixes get drafted](/concepts/fix-orchestrator): how an AI agent writes a fix and opens a draft pull request

## How Mushi Mushi judges a bug

- [The experience promise](/concepts/experience-promise): the one sentence every diagnosis and fix serves, and the seven promises behind it
- [How an experience broke](/concepts/how-it-broke): the plain labels for what a person lost, with an example each
- [Evidence, not confidence](/concepts/evidence-not-confidence): how sure a diagnosis is, and why a model's own percentage is never shown

## Everything else

[Knowledge graph](/concepts/knowledge-graph) ·
[Inventory & gates](/concepts/inventory-and-gates) ·
[Orchestrator hooks](/concepts/orchestrator-interop) ·
[Quality scoring](/concepts/judge-loop) ·
[Anti-gaming & reputation](/concepts/anti-gaming) ·
[Trigger modes](/concepts/trigger-modes) ·
[Rewards](/concepts/rewards) ·
[Closed-loop evolution](/concepts/closed-loop) ·
[Credentials](/concepts/credentials) ·
[Runtime config](/concepts/runtime-config)
