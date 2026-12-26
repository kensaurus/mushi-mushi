# index

Source: https://kensaur.us/mushi-mushi/docs/admin

---
description: Guide to the Mushi Mushi admin console. The Bugs list, fix drafts and pull requests, plain-English questions about your bug data, and links to every page.
---

# Mushi Mushi admin console

The console shows what your users reported, what broke and what is fixed.

## See it

The Mushi Mushi dashboard, the report button on a real app (glot.it), and light and dark screenshots. Click a picture to open the live page.

## Day-to-day

- [Bugs](/admin/reports): every bug report, sorted and searchable
- [Fixes](/admin/fixes): draft pull requests and their checks
- [SQL query](/admin/query): ask about your bug data in plain English on the **Ask** tab, or write read-only SQL

## The sidebar

The sidebar follows the job, top to bottom: [Home](/admin/dashboard) | [Bugs](/admin/reports),
**Signals** (its own page, `/signals`) | [Fixes](/admin/fixes), [Sign-offs](/admin/sign-offs) |
[Screens](/admin/screens), [Health](/admin/checks), [Promises](/admin/promises) | [Settings](/admin/settings),
with a thin rule between each band. Every other page is folded under one of them:

| Row | What it holds |
|---|---|
| Home | [All apps](/admin/portfolio), [Ops](/admin/ops) |
| Bugs | **Sort & file**: Similar bugs, Voice reports. **Reporters**: Reporter updates, Tester rewards, Spam & abuse |
| Fixes | Code map, Lessons, Releases, and for operators Research, UX runs and Improvement runs |
| Health | **Tests**: Scheduled tests, User stories, First-time user test, Personas. **Scans**: Security, Journey optimizer, Content checks, App blueprint, and for operators Full-stack audit and Design system |
| Settings | **Set up & connect**: Set up, Connect, Integrations, Editor agents. **Account**: Team, Manage apps, Spend credits, then **Choose sidebar pages** |

A row opens while you are on one of its pages, and a dot on a folded row means something under it needs you.
Some pages are optional: Ops, Similar bugs, Voice reports, Reporter updates, Tester rewards, Spam & abuse,
Code map, Releases, Research, UX runs, Improvement runs and Journey optimizer. Under **Settings → Display &
sidebar → Choose sidebar pages**, a switch shows or hides each one in its own group. All are shown by default
except Voice reports and Improvement runs. A hidden page still opens from ⌘K and by link.

Mushi Mushi operators also get a folded **Operator** section below Settings: Mushi Mushi health, Processing
jobs, CI runners, Providers & AI routes, Triage grading, AI prompts, Agent skills, SQL query, and All users
(super-admins only). **Help & support** stays in the sidebar footer. ⌘K groups its results the same way:
Home, Bugs, Fixes, Health, Settings, Operator.

## Deeper surfaces

[Agent skills](/admin/skill-pipelines) ·
[Tester rewards](/admin/rewards) ·
[Similar bugs](/admin/graph) ·
[Triage grading](/admin/judge) ·
[Weekly insights](/admin/intelligence) ·
[Fine-tuning](/admin/fine-tuning) ·
[Live collaboration](/admin/realtime) ·
[Editor agents (MCP)](/admin/mcp) ·
[Connect](/admin/connect)
