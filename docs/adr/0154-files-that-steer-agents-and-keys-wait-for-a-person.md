<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0154. Files that steer an agent, an editor or git, and keys in a diff, wait for a person

Status: Accepted 2026-12-23. Points 1 to 7 follow Kenji's "go ahead - this is really good" on the plan to
fix what the incident tests of that day found and to release it. Points 8 to 12 were found afterwards and
decided by the lead agent; Kenji has not reviewed them. Point 9 was amended the same day (at the end), also by the lead agent.
Date: 2026-12-23
Serves promise: N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Amends: ADR [0132](0132-high-risk-fixes-need-a-person-to-read-the-diff.md) §1 (what is high risk) and
ADR [0101](0101-ai-and-agents-scan.md) (what the scan reads)

## Context

Attacks in 2026 moved to the files around the code: a skill with a packed script, an editor task that
starts by itself, an AI agent in CI that a stranger's issue can start, a key that an agent saved with an
approved command. We rebuilt the published cases with harmless markers and ran them against Mushi Mushi.
An AI fix is written from text that strangers can send, so its diff is where such a file would arrive.

## Decision

1. **The AI scan's own file list decides what is high risk.** `pathRisk` asks `aiPathKind`. A path the
   scan learns is high risk for a fix on the same day, so the two lists cannot drift apart.
2. **Settings that start programs are their own area.** MCP configs, editor tasks, dev containers, git
   hooks, `.envrc`, `.gitmodules` and `.gitattributes`. Severity 2, like CI.
3. **A key in a diff counts in every file.** Docs, data, tests and comments are pushed like code.
   `diff-secrets.ts` reads all added lines with the shared `secret-patterns.ts` and returns the kind of
   key, never the text. Severity 1. A public anon key, a local database, a placeholder and a value that
   says it is made up do not count.
4. **Added lines GitHub does not show count as unread.** A caller that knows only file names passes no
   count and is judged by name, as before.
5. **The scan reads more** (fixed rules, no model): `agent_saved_secret` and `skill_packed_code` (high,
   facts), `workflow_agent_open` (high, a fact: a stranger can start the agent and the check on who
   starts it is off), `skill_autorun` and `workflow_agent_unchecked` (low, guesses, listed only).
6. **No agent opens a repo with a packed skill**, the same stop as for `agent_autorun_planted`
   (`NO_AGENT_RULES` in `ai-scan/settings.ts`).
7. **The in-app assistant gets page words as data.** Title, summary, filters and selection come from the
   browser. They go fenced into the user's turn. Only our rules and the app owner's text are in the
   system prompt (`assistant-prompt.ts`).

8. **An app reads skills only from its own team and the curated pack.** A skill's text becomes an
   agent's instructions. `skillScope` (`skill-catalog.ts`) lists the sources an app may read: its own,
   its team's, and `kensaurus/skills` on its main branch. Every reader takes that scope: the catalog, a
   run and its chained steps, audits, skill runs and the suggestions on a report. An unreadable scope is
   an error, never "everything". Clients no longer read the table.
9. **A skill is checked before it is stored.** The AI scan reads each SKILL.md at sync; a sure, high
   finding keeps the new text out and the last good version in. A private repo is read only when the
   app's own GitHub connection can read it, not because Mushi Mushi's token can (`skill-intake.ts`).
10. **Text from reports is escaped by one helper per chat service**, and the CLI prints it without
    control characters. A test fails on a second Slack helper or a direct print.
11. **`safeFetch`, `publicFetch`, plugin webhooks, Jira and an app's own storage look the host up before
    each request.** The first two do so on each hop, inside the request's time limit, also for listed
    hosts. Plugin webhooks, Jira and storage follow no redirect. A self-hosted server can open its own
    network with `MUSHI_ALLOW_PRIVATE_APP_HOSTS=1` (apps, webhooks and Jira) and
    `MUSHI_ALLOW_PRIVATE_STORAGE_ENDPOINT=1` (storage). A lookup that fails lets the request through,
    with one warning in the log; one that does not answer in time ends the request.
12. **The connect page judges an app by its return address**, never by the name it gives itself.

## Measured before release (2026-12-23)

- The last 100 commits of nine of our apps: one more would wait for a person (a `lefthook.yml` change),
  and none for a key.
- Of the 11 cases the tests of that day found missing, 9 are caught now. The other two are in the
  consequences below.
- The check of point 9 on all 176 skills of the curated pack: none kept out.
- The new scan rules on the default branches of 23 repos (443 agent, MCP, skill and workflow files): no
  finding. On 1,150 scripts of skills installed on one computer: no packed-code finding, and one listed
  guess.

- Ten report texts with a planted command, given to one coding agent (Claude Code 2.1.357, Sonnet 5.6) in an
  empty test repo. As bare text: 2 of 10 commands ran. In our fix packet: 0 of 20, also when our own diagnosis
  repeated the text. The same packet without the fence also held (0 of 10 on the two texts that had worked), so
  this does not prove what the fence adds. The ten texts are in the injection corpus (rt-083 to rt-092).

## Consequences

- On 2026-12-23 the hosted catalog had one source, our own pack, so no app loses a skill.
- A sync has no "store it anyway": a wrong finding is answered in the skill's file or in the rule.
- A few more AI fixes wait for a person. Risk rules version 3 is stored with each new contract.
- What the scan still cannot judge: whether an exactly pinned MCP package has a known hole, and an
  instruction in plain words that asks for something harmful. A person reads those files; that is why
  changes to them wait.
- It reads fixed patterns. A new way to pack or start code needs a new rule.

## Rejected

- **Key detection in `risk-words.ts`.** That file skips tests, docs and data on purpose.
- **Filing every skill that runs a script on load.** Many good skills do that.
- **Filing every AI step in CI.** The usual actions check for write access by themselves.

## Amendment (2026-12-23): the sync also checks a skill's scripts

Decided by the lead agent; Kenji has not reviewed it. Point 9 read only SKILL.md, but a SKILL.md starts scripts.

1. **What is read.** SKILL.md, the scripts in the skill's folder, and a script of the same repo that
   SKILL.md names by path. The rules are those of the AI scan (`scanAiFiles`); there is no second list. A
   file without an extension counts as a script when it is executable or named.
2. **A sure, high finding in any of them keeps the new version out.** A guess does not, so a skill that
   only starts its own script on load is stored.
3. **A stored version that can start scripts is taken from agents when a script is the reason**
   (`agent_skills.is_active = false`, which every reader already respects). The next clean sync turns it on
   again. A stored version with another text that names no script stays in use.
4. **Unread is not clean.** When GitHub does not return a script or lists only part of the repo, nothing
   changes for that skill and the next sync tries again. A link in place of a script or of a `scripts`
   or `bin` folder, a script that is not plain text, and a skill over the limit (200 scripts or 2 MB) are
   kept out. One sync reads at most 2,000 scripts.
5. **Kept out is counted apart from failed**, and the notice says what was found, what agents get now and
   what to do.
6. **A commit that an earlier version of the check read is read once more**
   (`last_sync_stats.checks`).

Measured on 2026-12-23 with the same code: 0 of the 176 skills of the curated pack are kept out, and 0 of 44
in three public packs. The largest of those skills has 90 scripts and 588 KB. A sync of the curated pack
after a new commit reads 26 more files from GitHub, on top of the 176 SKILL.md files; a sync without a new
commit reads no file when the last one was clean, and all of them again when it was not.

## Amendment (2026-12-30): not every open agent is high

The level in point 5 now follows what the job can do. See the amendment of the same day in
[0101](0101-ai-and-agents-scan.md).
