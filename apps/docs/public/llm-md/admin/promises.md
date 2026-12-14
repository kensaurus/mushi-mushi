# Promises

Source: https://kensaur.us/mushi-mushi/docs/admin/promises

---
title: Promises
description: "Promises in the Mushi Mushi console shows each of the seven promises' numbers for your users and for everyone, against their targets."
---

# Promises

**Route:** `/promises` (sidebar: **Promises**)

Mushi Mushi promises never to take a user's flow away from what they meant, and to show it when
that happens ([the experience promise](/concepts/experience-promise)). Each of its seven promises
has numbers. This page is one table of them:

| Column | What it shows |
|---|---|
| **Promise** | N1 to N7, its name and its state |
| **Number** | What is counted |
| **Your users** | The number over reports your app's users sent, with how many it rests on |
| **Everyone** | The same over every report: your team, agents and checks too. A number not counted from reports is the same in both |
| **Target** | What it is held to, or "No target yet" |
| **Window** | How many days it counts |
| **Newest data** | The newest row behind the number, never the time the page loaded |
| **State** | Meets target, Needs you, Measured with no target, Not measured (with why), Planned, or Predicted |

A number whose newest data is older than half its window needs you. A planned number (nothing
computes it yet) never counts toward its promise's state.

Home shows the same seven as tiles, with at most two numbers each.
