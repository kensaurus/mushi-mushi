// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/core/src/report-feeling.ts
 * PURPOSE: The reporter's optional "What happened?" choice (ADR 0131,
 *          docs/experience/breakdowns.md). Only the chosen value is sent, as
 *          `MushiReport.feeling`; the server keeps it in `reports.reporter_feeling`
 *          as evidence for triage, never as a classification on its own.
 *
 * The values and their order mirror REPORTER_FEELINGS in
 * packages/server/supabase/functions/_shared/experience-breakdown.ts.
 */

/** The choices, in the order the widget shows them. */
export const MUSHI_REPORT_FEELINGS = [
  'nothing_happened',
  'lost_or_reverted',
  'not_expected',
  'stuck_after_error',
  'dont_know_what_to_do',
  'changed_on_its_own',
  'numbers_dont_add_up',
] as const;

export type MushiReportFeeling = (typeof MUSHI_REPORT_FEELINGS)[number];

export function isMushiReportFeeling(value: unknown): value is MushiReportFeeling {
  return typeof value === 'string' && (MUSHI_REPORT_FEELINGS as readonly string[]).includes(value);
}
