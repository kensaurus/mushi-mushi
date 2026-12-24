/**
 * FILE: prompt-source.ts
 * PURPOSE: What the console's "Copy fix prompt" quotes from a report: the columns
 *          apps/admin/src/components/report-detail/fixPrompt.ts reads (its PromptReport),
 *          passed through report-for-model.ts like every other text for a coding agent.
 *
 * The console builds the prompt itself and cannot import the cleaning rules, so the report
 * detail answer carries this copy beside the stored columns. The logs are cut to what the
 * prompt can pick from; src/__tests__/prompt-source.test.ts builds both prompts and compares them.
 */
import { reportForModel, textForModel } from './report-for-model.ts'

type Row = Record<string, unknown>

/** Read by fixPrompt.ts. `component`, `stage2_partial`, `custom_metadata` and the logs are handled below. */
const COLUMNS = [
  'id', 'summary', 'title', 'description', 'severity', 'category', 'confidence', 'environment',
  'stage1_classification', 'stage2_analysis', 'stage2_model', 'reproduction_steps', 'processing_error',
  'app_version', 'sdk_package', 'sdk_version', 'source',
] as const

/** The newest lines kept whatever their level, and the most lines kept of one log. */
const NEWEST = 50
const MOST = 100

const field = (entry: unknown, key: string): unknown => (entry && typeof entry === 'object' ? (entry as Row)[key] : undefined)

/** 0 = error, 1 = warning, 2 = the rest: the order in which the prompt picks console lines. */
function consoleRank(entry: unknown): number {
  const level = String(field(entry, 'level'))
  return /error|fatal/i.test(level) ? 0 : /warn/i.test(level) ? 1 : 2
}

/** 0 = a failed request, the only ones the prompt picks. */
function networkRank(entry: unknown): number {
  const status = field(entry, 'status')
  return (typeof status === 'number' && (status >= 400 || status === 0)) || field(entry, 'error') ? 0 : 2
}

/** Every line that ranks below 2 and the newest ones, at most MOST: the lowest rank first, then the newest. In the log's order. */
function trimmed(log: unknown, rank: (entry: unknown) => number): unknown {
  if (!Array.isArray(log)) return log
  return log
    .map((entry, i) => ({ entry, i, rank: rank(entry) }))
    .filter((l) => l.rank < 2 || l.i >= log.length - NEWEST)
    .sort((a, b) => a.rank - b.rank || b.i - a.i)
    .slice(0, MOST)
    .sort((a, b) => a.i - b.i)
    .map((l) => l.entry)
}

/** Never throws, never changes `row`. */
export function promptSourceOf(row: Row): Row {
  const picked: Row = {}
  for (const column of COLUMNS) picked[column] = row[column] ?? null
  return {
    ...reportForModel({
      ...picked,
      console_logs: trimmed(row.console_logs ?? null, consoleRank),
      network_logs: trimmed(row.network_logs ?? null, networkRank),
      // The prompt reads only where the report came from.
      custom_metadata: { source: field(row.custom_metadata, 'source') ?? null },
    }),
    component: typeof row.component === 'string' ? textForModel(row.component) : null,
    stage2_partial: reportForModel({ stage2_analysis: row.stage2_partial ?? null }).stage2_analysis ?? null,
  }
}
