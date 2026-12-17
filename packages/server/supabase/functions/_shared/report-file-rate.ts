/**
 * FILE: packages/server/supabase/functions/_shared/report-file-rate.ts
 * PURPOSE: The hourly limit every filing route shares. Apart from report-file.ts, so the routes that only
 *          need the limit (in api-loop, at its upload budget) do not carry the whole filing schema.
 */

/** Reports one app may file per hour (console, CLI, MCP and audits together). */
export const FILED_REPORTS_PER_HOUR = 30
export const FILE_REPORT_RATE_SCOPE = 'admin_report_file'
