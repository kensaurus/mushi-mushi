<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0154. Files that steer an agent, an editor or git, and keys in a diff, wait for a person

Status: Accepted 2026-12-23. Points 1 to 7 follow Kenji's "go ahead - this is really good" on the plan to
fix what the incident tests of that day found and to release it. Points 8 and 9 were found afterwards and
decided by the lead agent; Kenji has not reviewed them.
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
