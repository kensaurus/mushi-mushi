# Anti-gaming & reputation

Source: https://kensaur.us/mushi-mushi/docs/concepts/anti-gaming

---
title: Anti-gaming & reputation
description: How Mushi Mushi scores reporters, which devices it flags for review, and how often the widget may ask on its own.
---

# Anti-gaming & reputation

Bug-report platforms attract two failure modes:

1. **Spam**: people or scripts sending reports to collect points.
2. **Fatigue**: real users who are asked to report a bug too often.

Mushi Mushi flags the first for you to review and limits the second.

## Reporter reputation

Each anonymous reporter is identified by a stable `reporter_token_hash`.
It is a one-way key derived from the random token the SDK keeps on the
device, so the value you see in the console cannot be used to read or reply
to that reporter's threads.
Outcomes accrue to the token, each once per report:

| Outcome     | Points |
| ----------- | -----: |
| `confirmed` |    +50 |
| `fixed`     |    +25 |
| `dismissed` |     -5 |
| `spam`      |      0 |

Each reporter also has a score. It starts at 1 and stays there while no report is
dismissed. It is `(confirmed + 1) / (confirmed + dismissed + 1)`, never below 0.1, and
is worked out each time a report is confirmed or dismissed.
The score scales the points of rules that allow it, such as sending a report.
It does not decide whether a report is stored or diagnosed.

## What gets flagged

Every report that comes in through the SDK key is checked. A device is flagged when:

- 5 or more reporters share one SDK device fingerprint
- more than 3 reporters share one IP address and browser
- one reporter sends more than 10 reports in 24 hours

A flag never blocks a report: it is stored and diagnosed like any other. The
flagged device shows on the [Spam & abuse](/admin/anti-gaming) page with the
reason, where you can clear the flag, mark the device as your own, or flag one
by hand. If the reporter takes part in [rewards](/concepts/rewards), the flag
takes them off the leaderboard and holds their payouts for review.

Two more limits apply to incoming reports. A project takes 120 reports a minute
unless you change it ([HTTP API](/quickstart/http-api)). When the same reporter
sends the same report again within a minute, no second one is made.

## Prompt limits

The web SDK can open the widget by itself, for example after a rage click. To
avoid nagging, it stops by default:

- after **2 prompts** since the page was loaded, one per kind of trigger
- for **24 hours** after someone closes a prompt
- after **3 closed prompts** in a row, for good
- for **30 minutes** after a prompt when the page is loaded again

These are per browser. Change them with [`proactive.cooldown`](/sdks/web). They
do not affect people who open the widget themselves.

The web widget has no minimum text length. In React Native, sending needs 8
characters or a screenshot; `widget.minDescriptionLength` changes that.
