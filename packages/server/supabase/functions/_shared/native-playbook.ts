/**
 * FILE: packages/server/supabase/functions/_shared/native-playbook.ts
 * PURPOSE: The known native error section for a report's prompt or fix packet
 *          (ADR 0086 decision 7), and the app's open native_config reports it
 *          lists as step 1.
 *
 * Thin on purpose: `api` and `api-ext` import this, and their uploads sit at
 * Supabase's size limit (scripts/deploy-edge-function.test.mjs budgets). It
 * must never import the native config checker (native-config-db.ts,
 * native-config/: check, plugin facts, config parsing, the npm tarball
 * reader), not even for a type: the upload follows `import type` lines too.
 * native-config-db.ts re-exports all of this for the workers.
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { matchNativeErrorPlaybook, nativeErrorPlaybookSection, nativePlaybookText, PLAYBOOK_LOG_LINES, type NativeConfigFindingRef } from './native-error-playbook.ts'
import { reportForModel } from './report-for-model.ts'

type Db = ReturnType<typeof getServiceClient>

const plog = log.child('native-config')

export const NATIVE_CONFIG_SOURCE = 'native_config'
export const NATIVE_CONFIG_OPEN_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'] as const

/** Open native config findings of an app, for the known-error playbook (native-error-playbook.ts). */
export async function openNativeConfigFindings(db: Db, projectId: string): Promise<NativeConfigFindingRef[]> {
  const { data, error } = await db
    .from('reports')
    .select('id, summary, environment')
    .eq('project_id', projectId)
    .eq('source', NATIVE_CONFIG_SOURCE)
    .in('status', [...NATIVE_CONFIG_OPEN_STATUSES])
    .limit(20)
  if (error) return []
  return ((data ?? []) as Array<{ id: string; summary: string | null; environment: Record<string, unknown> | null }>).flatMap((r) => {
    const env = r.environment ?? {}
    if (typeof env.pluginId !== 'string' || typeof env.key !== 'string') return []
    const platforms = (Array.isArray(env.platforms) ? env.platforms : []).filter((p): p is 'android' | 'ios' => p === 'android' || p === 'ios')
    return [{ reportId: r.id, platforms, pluginId: env.pluginId, key: env.key, title: r.summary ?? `${env.pluginId} ignores ${env.key}` }]
  })
}

const PLAYBOOK_REPORT_COLUMNS = 'id, project_id, source, summary, description, console_logs'

/**
 * A stored row for nativePlaybookForReport, cleaned for a prompt: only the texts a match reads.
 * Cleaning whole logs, up to 5 MB, took up to 0.8 s of computing time.
 */
export function playbookSource(row: Record<string, unknown>): Record<string, unknown> {
  const read: Record<string, unknown> = {}
  // Only what the row has: a missing column is read again.
  for (const col of PLAYBOOK_REPORT_COLUMNS.split(', ')) if (col in row) read[col] = row[col]
  if ('console_logs' in read) read.console_logs = Array.isArray(read.console_logs) ? read.console_logs.slice(0, PLAYBOOK_LOG_LINES) : null
  return reportForModel(read)
}

/**
 * The known native error section for a report's diagnosis or fix prompt (ADR
 * 0086 decision 7): '' when no signature matches, so an ordinary report costs
 * no database read. A row without `console_logs` (a caller that selected
 * fewer columns) is read again for the text. A match lists the app's open
 * native_config reports as step 1. Never throws: a failure means no section.
 *
 * `quoteEvidence`: false for Stage 2 (air gap: Mushi's own text only), true
 * where the prompt already holds the raw report (Stage 1, the fix prompts).
 */
export async function nativePlaybookForReport(
  db: Db,
  row: Record<string, unknown>,
  opts: { quoteEvidence: boolean },
): Promise<string> {
  try {
    if (row.source === NATIVE_CONFIG_SOURCE) return ''
    let report = row
    if (!('console_logs' in row) && typeof row.id === 'string') {
      const { data } = await db.from('reports').select(PLAYBOOK_REPORT_COLUMNS).eq('id', row.id).maybeSingle()
      if (data) report = { ...(data as Record<string, unknown>), ...row }
      if (report.source === NATIVE_CONFIG_SOURCE) return ''
    }
    const text = nativePlaybookText(report)
    if (matchNativeErrorPlaybook(text).length === 0) return ''
    const projectId = typeof report.project_id === 'string' ? report.project_id : null
    const findings = projectId ? await openNativeConfigFindings(db, projectId) : []
    return nativeErrorPlaybookSection({ text, nativeConfigFindings: findings, quoteEvidence: opts.quoteEvidence })
  } catch (err) {
    plog.warn('native playbook section failed', { reportId: row.id, error: errorForLog(err) })
    return ''
  }
}
