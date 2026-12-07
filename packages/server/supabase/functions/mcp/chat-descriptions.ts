/**
 * Tool descriptions on a chat connection (`/read-only`, `?features=chat`; ADR 0097).
 *
 * The catalog text is written for editors: it points at sibling tools a chat
 * connection does not have, and says "call this first". Anthropic's connector
 * directory rejects descriptions that tell Claude which tools to call, so a
 * chat connection says what each tool returns and when it is useful.
 *
 * Each entry swaps one passage of the catalog description. A test fails when a
 * passage is no longer in the catalog, so an edit there cannot bring the
 * editor wording back unnoticed.
 */
export const CHAT_DESCRIPTION_EDITS: Readonly<Record<string, ReadonlyArray<readonly [from: string, to: string]>>> = {
  investigate_app: [
    [
      'For one issue in depth use get_report_detail; for the priority list of what to do next use triage_next_steps.',
      'get_report_detail covers one issue in depth, and triage_next_steps has the priority list.',
    ],
  ],
  triage_next_steps: [
    [
      'Call this first when the user asks "what needs my attention / what should I triage or fix".',
      'Useful for "what needs my attention?" or "what should I fix next?".',
    ],
  ],
  get_recent_reports: [
    [
      'Use to survey open reports; for one report use get_report_detail, to find a bug by text use search_reports.',
      'Useful for an overview of open reports. get_report_detail covers one report, and search_reports finds reports by text.',
    ],
  ],
  search_reports: [
    [
      'Use to find reports by free text ("checkout flakiness"); use get_similar_bugs to dedupe a known component/bug, or get_recent_reports to list without a query.',
      'Useful for finding reports by free text ("checkout flakiness"). get_recent_reports lists reports without a query.',
    ],
  ],
  get_report_detail: [
    [
      'Use when you have a reportId and need everything about it; for evidence only use get_report_evidence, for the activity thread use get_report_timeline, for a one-call fix bundle use get_fix_context.',
      'Useful for everything about one report. get_report_evidence has the logs and traces, get_report_timeline the activity, and get_fix_context the likely fix.',
    ],
  ],
  get_report_evidence: [
    ['Faster than calling get_report_detail + report timeline separately.', 'Useful for finding out why one report happened.'],
  ],
  get_report_timeline: [
    [
      'Use to see what happened end-to-end on a report thread; use get_report_detail for the static record or get_fix_timeline to debug one fix attempt.',
      'Useful for seeing what happened to a report from start to finish.',
    ],
  ],
  get_similar_bugs: [
    [
      'Use to dedupe before filing or group regressions; use search_reports for general free-text search.',
      'Useful for checking whether a bug was reported before.',
    ],
  ],
  get_fix_context: [
    [
      'Use before writing a fix; use triage_issue for a multi-report review packet, or suggest_fix for just the Stage-2 hint.',
      'Useful for explaining the likely cause of a bug and which files a fix would touch.',
    ],
  ],
  get_timeline: [
    [
      "Use get_surface_history with a surface key for that screen's screenshots, scores and kept changes; get_ux_run with a run id for one run.",
      'Useful for "is the app getting better?" and "what changed in the last release?".',
    ],
  ],
  get_backend_health: [
    ['Uses the read-only Supabase MCP client via the stored PAT.', 'Reads the linked Supabase project through a read-only connection.'],
    [
      'This is the read-only fast path — use run_fullstack_audit for the full scorecard including gate results.',
      'Read-only. Useful for "is the backend healthy?".',
    ],
  ],
  get_journeys: [
    [
      "Each finding's prompt is a ready instruction for a coding agent in the app's repo.",
      "Each finding's prompt is text the user can paste into a coding agent.",
    ],
    [
      'With no scan yet, call scan_site_journeys first; for event-level funnels use query_funnel or get_user_paths.',
      'Useful for "where do people get stuck?".',
    ],
  ],
  get_product_events_summary: [
    [
      'Use first to learn which event names exist before calling query_funnel or get_user_paths; use run_nl_query for ad-hoc SQL over the same rows.',
      'Useful for seeing which events the app sends and how often.',
    ],
  ],
  diagnose_setup: [
    [
      'The one setup-diagnosis entry point — use this instead of separate connection/ingest checks.',
      'Useful for "why are no reports arriving?".',
    ],
  ],
  search_mushi_docs: [
    [
      'Use before guessing API shapes, tool names, or RPC names, then get_mushi_doc to read a page; use run_nl_query for questions about your own project data, not the docs.',
      'Useful for questions about how Mushi Mushi works. get_mushi_doc returns a whole page.',
    ],
  ],
  get_mushi_doc: [
    ['Use after search_mushi_docs when an excerpt is not enough.', 'Useful when an excerpt from search_mushi_docs is not enough.'],
  ],
  search: [
    [
      'Pass an id to fetch for the full text. Same contract ChatGPT connectors use; in other clients search_reports gives scores and filters.',
      'fetch returns the full text for an id. search_reports adds scores and filters for reports.',
    ],
  ],
  list_projects: [
    [
      'Call this first when MUSHI_PROJECT_ID is not configured — use the returned id with subsequent tool calls. If multiple projects are returned, pass the target projectId explicitly to project-scoped tools. Multi-project tip: run `mushi setup --all-projects` in your terminal to create one named MCP server entry per project in .cursor/mcp.json.',
      'The other tools take one of these ids as projectId. Useful for seeing which apps this connection reaches.',
    ],
  ],
  get_account_overview: [
    [
      'Call this at the start of a multi-repo or multi-app triage session to orient yourself.',
      'Useful for comparing several apps at a glance.',
    ],
  ],
}

/** A tool's description as a chat connection lists it. */
export function chatDescription(name: string, description: string): string {
  return (CHAT_DESCRIPTION_EDITS[name] ?? []).reduce((text, [from, to]) => text.replace(from, () => to), description)
}

/**
 * A triage_next_steps step as a chat connection returns it. Chat has no
 * triage_issue or reply_to_reporter, so the step points at the report and the
 * console. The steps themselves stay word for word the same as the stdio
 * server's (triage-waiting-parity.test.ts).
 */
export function chatStep<T extends { reason: string; tool?: string }>(step: T): T {
  return {
    ...step,
    reason: step.reason.replace(/answer with reply_to_reporter\.$/, 'answer in the Mushi Mushi console.'),
    ...(step.tool === 'triage_issue' ? { tool: 'get_report_detail' } : {}),
  }
}
