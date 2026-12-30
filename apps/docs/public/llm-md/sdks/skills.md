# Agent skills

Source: https://kensaur.us/mushi-mushi/docs/sdks/skills

---
title: Agent skills
description: Install Mushi Mushi agent playbooks into Cursor and Claude Code, sync them into the console catalog, and attach skill chains to bug reports.
---

# Agent skills

**Skills** are SKILL.md playbooks your AI coding agent reads on demand: bug triage, fix-and-ship, QA sweeps, security audits, and more. Mushi Mushi syncs compatible repos into a project catalog and recommends the best skill when a report is classified.

## Install skills into your editor

From the public [Connect page](/connect), pick **Skills** and run:

```bash
npx skills add kensaurus/mushi-mushi
```

That adds the seven Mushi Mushi skills in the repo's `skills/` folder to your local agent:

| Skill | What it covers |
|-------|----------------|
| `mushi-mushi` | Start here: the loop in one page, and which skill to use next |
| `mushi-setup` | Install the SDK with the wizard, sign in, and wire the MCP server into the editor |
| `mushi-triage` | Triage a report from the editor: evidence, diagnosis, similar bugs, blast radius, then fix it here or dispatch a fix agent |
| `mushi-debug` | A pass/fail health check (CLI, API, report pipeline, AI keys, QA runs), then targeted fixes for whatever failed |
| `mushi-test` | Map user stories from a live URL, generate and run Playwright tests, and smoke-test the whole loop end to end |
| `mushi-sdk-upgrade` | Upgrade the SDK, move from `@mushi-mushi/*` to `mushi-mushi`, and apply renamed options |
| `mushi-check-live-app` | Send a live site through the free Production Check before installing anything |

The Cursor plugin and the Claude Code plugin (`mushi-debugger`) ship the same seven skills, so installing either plugin gives you them too.

Workflow skills such as `workflow-fix-and-ship` are not in this set. They come from the skill sources you sync into the console catalog: a new project starts with none, and the console suggests adding [`kensaurus/skills`](https://github.com/kensaurus/skills).

## How skills connect to Mushi Mushi [#how-skills-connect-to-mushi]

```
GitHub repo (SKILL.md files)
  → skill-sync edge function (daily + manual)
  → agent_skills catalog in your project
  → classify-report recommends skills per bug
  → Agent skills page runs a chain against a report
```

## Console & MCP

| Surface | What to read |
|---------|----------------|
| [Agent skills (console)](/admin/skill-pipelines) | Catalog, live pipeline runs, skill sources |
| [MCP server](/sdks/mcp) | `list_skills`, `start_skill_pipeline`, `checkin_pipeline_step` |
| [Connect hub](/connect) | One-click skills install lane |

## Related

- [Agent skills operator guide](/admin/skill-pipelines): handoff vs cloud execution
- [MCP tools reference](/sdks/mcp-tools): full tool catalog
- [From a report to a fix](/quickstart/incident-loop): start here if prod is broken right now
