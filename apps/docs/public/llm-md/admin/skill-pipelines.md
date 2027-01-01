# Agent skills

Source: https://kensaur.us/mushi-mushi/docs/admin/skill-pipelines

---
title: Agent skills
description: Agent skills in Mushi Mushi recommend skills from the kenji skills and skills.sh ecosystem for each classified bug and run them as pipelines during review.
robots:
  index: false
  follow: true
---

# Agent skills (skill pipelines)

**Route:** `/skills` (sidebar: **Operator › Agent skills**, operators only; the page was called Skill Pipelines before)

Agent skills bring the [kenji skills / skills.sh](https://github.com/kensaurus/skills) agent-skill ecosystem into Mushi Mushi bug review. When a bug report is classified, Mushi Mushi recommends the most relevant Cursor agent skills — and you can attach a skill chain to any report, visualize it as a live React Flow pipeline, and execute it either as a handoff to your local Cursor (now Grok Build) agent or automatically via Cursor Cloud.

---

## How it works

```
git repo skills/SKILL.md (kenji skills or any skills.sh-compatible repo)
  → skill-sync syncs SKILL.md files into the agent_skills catalog (daily cron)
  → classify-report Stage 2 recommends top 3 skills per report (pgvector similarity)
  → You start a pipeline run from the Report Detail page (or via CLI/MCP)
  → Mushi composes a "run packet" — skill instructions + full report context
  → Console renders the chain as a live React Flow pipeline
  → Steps update in real-time as your Cursor agent checks them in
```

---

## The three tabs

### Skill Catalog

Browse the full skill catalog grouped by category (`workflow`, `debug`, `test`, `audit`, `enhance`, …). Search by name or description. Open a skill to preview its SKILL.md, then under **Apply to a report** paste a report ID, pick a **Mode** and click **Start pipeline**.

### Pipeline Runs

All pipeline runs for your project — past and active. Click a run to see the live React Flow visualization with step-level status (pending → running → passed / failed). Subscribe to real-time updates without refreshing.

### Sources

Manage the GitHub repos whose SKILL.md files are synced into your project's catalog. A new project starts with no sources; the page suggests adding [`kensaurus/skills`](https://github.com/kensaurus/skills), free step-by-step playbooks for coding agents. Any [skills.sh](https://skills.sh)-compatible repo works.

---

## Execution modes

| Mode | Description | When to use |
|------|-------------|-------------|
| **Handoff** (default) | Mushi Mushi composes a run packet you paste into Cursor | Local development, free, full Cursor IDE experience |
| **Cloud** (opt-in) | Each step dispatches a Cursor Cloud agent run automatically | CI pipelines, async execution, PM-driven automation |

---

## Triage links (`?skill=`)

Share a pre-loaded review link with any team member:

```
https://mushi.kensaur.us/reports/<report-id>?skill=workflow-fix-and-ship
```

When opened, the report detail page pre-selects the skill and prompts to start the pipeline. Useful for PMs handing off to devs, or for embedding in Slack/Linear notifications.

---

## CLI quick reference

```bash
# Browse the skill catalog
npx mushi-mushi skills list
npx mushi-mushi skills list --category workflow
npx mushi-mushi skills list --search "fix bug"

# View full skill instructions
npx mushi-mushi skills show workflow-fix-and-ship

# Trigger skill sync (after adding a new source)
npx mushi-mushi skills sync

# Start a pipeline for a report
npx mushi-mushi pipeline start <reportId> --skill workflow-fix-and-ship
npx mushi-mushi pipeline start <reportId> --skill workflow-fix-and-ship --mode cloud

# Watch a pipeline run and print the context packet
npx mushi-mushi pipeline watch <runId>

# Check in a step (report your progress back to Mushi)
npx mushi-mushi pipeline checkin <runId> --step 0 --status passed
npx mushi-mushi pipeline checkin <runId> --step 1 --status failed --notes "Build failed: missing dep"
```

---

## MCP tools

Use these from your Cursor agent to close the loop without leaving the IDE:

| Tool | Scope | Description |
|------|-------|-------------|
| `list_skills` | read | Browse the skill catalog |
| `get_skill` | read | Full skill body + chain |
| `start_skill_pipeline` | write | Attach a skill to a report and get the run packet |
| `get_pipeline_run` | read | Fetch the context packet and step statuses |
| `checkin_pipeline_step` | write | Report step completion — PM sees it live in the console |

---

## Security

An app reads skills only from its own repos in the Sources tab, from the repos of apps in the same team, and from the pack Mushi Mushi curates (`kensaurus/skills`). Arbitrary URLs are never fetched.

- Another team's skills never reach your catalog, your run packets or the skills suggested on a report
- A private repo syncs only when this app's own GitHub connection can read it
- The [AI and agents scan](/admin/security#ai-and-agents) reads a skill before it is stored: its SKILL.md, the scripts in its folder, and any script of the same repo that the SKILL.md names. If the SKILL.md has hidden characters or pipes a download into a shell, or a script unpacks hidden code and runs it, the new version is kept out and the source says which file and line
- The version from before stays in use. If that version can start scripts and one of them went bad, agents do not get the skill until a sync finds it clean. A run that already started does not give out that step either and says why; finished steps stay readable
- A run keeps the skill text it started with. If a paused skill comes back with a new text, start a new run to use it
- A script that GitHub does not return is not taken as clean: nothing changes for that skill, and the next sync tries again. A link in place of a script, or more than 200 scripts or 2 MB in one skill, keeps the new version out
- Secret-pattern scan before embedding or storing any SKILL.md body
- Skill content flows *into* LLM prompts only — never executed against raw user strings (air-gap preserved)
- Description length enforced at ≤ 1024 chars per the Agent Skills spec
- Run packet capped at 40,000 chars to prevent context overflows

---

## Adding a new skill source

### Go to Agent skills → Sources

Click **Add source** and enter the GitHub `owner/repo` slug (e.g. `myorg/my-skills-repo`).

### Trigger a sync

Click **Sync now** or run `mushi skills sync`. The `skill-sync` edge function fetches all `skills/*/SKILL.md` files, parses frontmatter, embeds descriptions, and upserts the catalog.

### Browse the new skills

Switch to the **Skill Catalog** tab. New skills appear grouped by category prefix.
