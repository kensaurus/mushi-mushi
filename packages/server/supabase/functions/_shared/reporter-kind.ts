/**
 * FILE: packages/server/supabase/functions/_shared/reporter-kind.ts
 * PURPOSE: Who wrote a report, in five words: an end user of the app, a
 *          member of the team (operator), a paid tester, an agent, or a machine. "People's
 *          reports first" (the Fixes queue) and the precision ledger read it.
 *
 *          reportSourceKindOf says where a report came from (a user, Sentry, a
 *          check, a backlog import). That is not who wrote it: on 2026-12-05
 *          reports an agent filed through the console API (custom_metadata
 *          `source: 'admin_file'`, `filed_via: 'api_key'`) and agent sweeps
 *          sent through the widget read as people's reports. This file is the
 *          one answer.
 *
 *          The rules, in order:
 *            1. a stored `reporter_kind` wins;
 *            2. a console test report is the operator's; a report filed in the
 *               console is the operator's, one filed with an API key an agent's,
 *               and one filed by an AI agent's own account an agent's whatever
 *               door it used (2026-12-17: an agent files through a console
 *               session too, and 280 of its findings read as the team's). The
 *               filing route decides it at insert, for the reason in rule 6;
 *            3. Sentry, alarms and setup tasks are machines; a check is a
 *               machine, except an agent's walk (fresh eyes, skill runs, the
 *               older audit loop); a backlog import is an agent's;
 *            4. a report through the widget, the SDK, voice or a store review is
 *               an end user's, unless the SDK captured it on its own (machine),
 *               an agent's tool sent it, or it is a seeded sample;
 *            5. Linear issues are the team's; any other source is a machine;
 *            6. an end user's report (rule 4) written by a member of the team is
 *               not an end user's (review r7 S2, 2026-12-10: on mushi-mushi 11
 *               of 15 widget reports in 30 days were the team's own, filed
 *               through the console's own widget): an AI agent's own account
 *               (MUSHI_AGENT_USER_IDS) makes it the agent's, any other member
 *               of the app's organization the operator's. "Member" is the
 *               report's reporter_user_id, or a JWT-verified end_users row's
 *               jwt_subject. end_users.external_user_id is not read, but a
 *               JWT-verified link writes the host app's id into
 *               reporter_user_id (api/helpers.ts); it matches a member only
 *               when it equals that member's auth.users id.
 *
 *            7. an end user's report (rule 4) linked to a paid tester
 *               (reports.tester_id, Mushi Bounties) is the tester's (owner's
 *               console audit, 2026-12-16: paid testers are not the app's
 *               users, so their reports leave "Your users" and get their own
 *               colour). It is checked before rule 6: tester_id is set by the
 *               server when the tester's submission is ingested, while
 *               reporter_user_id is only what the SDK claims.
 *          reporter_user_id is what the SDK claims (metadata.user), not
 *          proven. Accepted (lead, on the owner's delegation, review r7): a
 *          forged id can only relabel the forger's own report. It leaves "Your
 *          users" and stops getting close notices; it cannot hide anyone
 *          else's report.
 *
 *          Migration 20261207140000 fills `reports.reporter_kind` on insert
 *          with the same rules (reports_reporter_kind_fill); 20261216200000
 *          adds rule 6's team check (report_reporter_on_team), also when a
 *          report is linked to its reporter after insert; 20261218120000 adds
 *          rule 7 (tester_id), on insert and when the link is set after insert.
 *          The database cannot
 *          read MUSHI_AGENT_USER_IDS (a secret), so the agent half of rule 6
 *          is decided only at insert, in TS (api/helpers.ts ingestReport sets
 *          the kind itself); in SQL an agent account is a member, so its
 *          reports read 'operator' where TS did not run. The runtime test
 *          checks the two agree. Pure: no Deno or database imports.
 */

import { reportSourceKindOf } from './report-source-kind.ts'

export const REPORTER_KINDS = ['end_user', 'operator', 'tester', 'agent', 'machine'] as const
export type ReporterKind = (typeof REPORTER_KINDS)[number]

/** Sources a person of the app writes through (the widget, the SDK, voice notes, store reviews). */
const END_USER_SOURCES: ReadonlySet<string> = new Set(['widget', 'sdk', 'api', 'voice', 'store_review'])

/** Checks an agent runs (a walk of the app, a skill), not a fixed scanner. */
const AGENT_CHECK_SOURCES: ReadonlySet<string> = new Set(['fresh_eyes', 'skill_run'])

/** SDK triggers that file a report with nobody writing it (bug-state.ts AUTO_CAPTURE_TRIGGERS). */
const AUTO_CAPTURE_TRIGGERS: ReadonlySet<string> = new Set(['window-error', 'unhandled-rejection', 'captureException', 'captureMessage'])

/** custom_metadata.source prefixes of an agent's own tool sending through the widget. */
const AGENT_METADATA_PREFIXES: readonly string[] = ['audit-loop', 'console-sweep', 'mushi_drain_review']

/** custom_metadata.source of a seeded sample, never a person's words. */
const SEEDED_METADATA_SOURCES: ReadonlySet<string> = new Set(['mushi_sample', 'mushi-marketing-seed'])

export interface ReporterKindInput {
  reporter_kind?: string | null
  source?: string | null
  /** custom_metadata->>source */
  metadata_source?: string | null
  /** custom_metadata->>filed_via ('console' | 'api_key') on a filed report. */
  filed_via?: string | null
  /** environment->>platform */
  platform?: string | null
  proactive_trigger?: string | null
  /**
   * Rule 6: the reporter is a member of the app's organization (reporter_user_id, or a JWT-verified
   * end user's jwt_subject). The caller looks it up; the SQL trigger does it itself.
   */
  reporter_on_team?: boolean | null
  /** Rule 6: the reporter is an AI agent's own account (fix-decisions.ts isAgentAccount). */
  reporter_is_agent?: boolean | null
  /** Rule 7: the report is linked to a paid tester (reports.tester_id is set). */
  tester_linked?: boolean | null
}

export function isReporterKind(v: unknown): v is ReporterKind {
  return typeof v === 'string' && (REPORTER_KINDS as readonly string[]).includes(v)
}

export function reporterKindOf(row: ReporterKindInput): ReporterKind {
  if (isReporterKind(row.reporter_kind)) return row.reporter_kind
  const meta = row.metadata_source ?? ''
  if (meta === 'admin_test_report') return 'operator'
  if (meta === 'admin_file') return row.filed_via === 'console' && !row.reporter_is_agent ? 'operator' : 'agent'
  if (AGENT_METADATA_PREFIXES.some((p) => meta.startsWith(p))) return 'agent'

  const source = row.source ?? ''
  const kind = reportSourceKindOf({ source: row.source ?? null, metadata_source: row.metadata_source ?? null, platform: row.platform ?? null })
  if (kind === 'backlog') return 'agent'
  if (kind === 'check') return AGENT_CHECK_SOURCES.has(source) ? 'agent' : 'machine'
  if (kind !== 'user' && kind !== 'test') return 'machine'

  if (source === 'linear') return 'operator'
  if (!END_USER_SOURCES.has(source)) return 'machine'
  if (SEEDED_METADATA_SOURCES.has(meta)) return 'machine'
  const trigger = row.proactive_trigger ?? ''
  if (AUTO_CAPTURE_TRIGGERS.has(trigger) || trigger.startsWith('node-')) return 'machine'
  if (row.tester_linked) return 'tester'
  if (row.reporter_is_agent) return 'agent'
  if (row.reporter_on_team) return 'operator'
  return 'end_user'
}

/** A person wrote it: an end user of the app, a member of the team or a paid tester. */
export function reportedByPerson(row: ReporterKindInput): boolean {
  const k = reporterKindOf(row)
  return k === 'end_user' || k === 'operator' || k === 'tester'
}
