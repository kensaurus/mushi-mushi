# Triage a Mushi Report

Investigate a bug report end-to-end using the Mushi MCP tools, then present findings and recommendations.

## Steps

1. If no project ID is known, call `list_projects` to discover accessible projects.
2. If a specific report ID was provided, skip to step 3. Otherwise call `get_recent_reports { limit: 10 }` (newest first; add `status: "classified"` for diagnosed, unfixed reports) and ask the user to pick one.
3. Call `get_fix_context { reportId: "<id>" }` for the diagnosis, the steps to repeat it, the files and the logs.
4. Call `search_reports` with the summary of the bug to find similar ones.
5. Present a structured summary:
   - **Severity / Status**: `[CRITICAL] "Login fails on mobile" — open`
   - **Root cause hypothesis**: based on console logs and screenshot
   - **Similar bugs**: what step 4 found, or "none found"
   - **Blast radius**: affected component / user segment
   - **Recommended action**: the suggested fix from step 3, with the files it touches
6. Ask the user if you should fix it. **Do not change code or call `dispatch_fix` without confirmation.**

## Output format

> ### Triage: [Report Title]
>
> **Severity**: {severity} | **Status**: {status}
>
> **Evidence summary**: {1–2 sentence hypothesis from console logs / screenshot}
>
> **Similar bugs**:
> - {title} — {status}
>
> **Blast radius**: {affected scope}
>
> **Recommended next action**: {the suggested fix, in one sentence}
>
> Shall I fix it? Reply "yes" to proceed.
