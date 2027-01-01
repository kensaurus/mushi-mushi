/**
 * FILE: apps/admin/src/components/code-health/codeSizes.ts
 * PURPOSE: What GET /v1/admin/code-health answers (mirrors code-health.ts), and the series Code size draws from it.
 */

interface TrendPoint {
  ts: string
  value: number
  dimension: string | null
}

interface BundleTrends {
  mobile: Record<string, TrendPoint[]>
  web: TrendPoint[]
  godFileCounts: Record<string, TrendPoint[]>
  maxFileLoc: Record<string, TrendPoint[]>
  /** Absent from servers older than 2026-12-12. */
  unknownKnowns?: Record<string, TrendPoint[]>
}

export interface GodFileFinding {
  id: string
  rule_id: string
  severity: 'error' | 'warn' | 'info'
  file_path: string | null
  line: number | null
  message: string
  suggested_fix: Record<string, string | number | boolean | null> | null
}

export interface CodeHealthSummary {
  error_count: number
  warn_count: number
  max_loc: number | null
  latest_bundle_kb: number | null
}

export interface CodeHealthResponse {
  trends: BundleTrends
  godFiles: GodFileFinding[]
  latestRunAt: string | null
  latestRunStatus: string | null
  /** The newest size, also when it is older than the charts reach. Absent from older servers. */
  latestSizeAt?: string | null
  summary: CodeHealthSummary
}

export interface SizeSeries {
  label: string
  points: TrendPoint[]
}

/** A size sent in KB, in MB once it is that large: "19718.0 KB" is hard to read. */
export function sizeWords(kb: number): string {
  return Math.abs(kb) >= 1000 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(1)} KB`
}

/** iOS and Android added up. Nobody downloads both, so no target fits it. */
export const BOTH_PHONES = 'Mobile bundle (iOS and Android together)'

/** The web bundle first, then each mobile one. */
export function bundleSizeSeries(trends: BundleTrends | undefined): SizeSeries[] {
  if (!trends) return []
  const series: SizeSeries[] = []

  if (trends.web.length > 0) {
    series.push({ label: 'Web bundle', points: trends.web })
  }

  const MOBILE_LABELS: Record<string, string> = { combined: 'Mobile bundle', ios: 'iOS bundle', android: 'Android bundle' }
  for (const [dim, points] of Object.entries(trends.mobile)) {
    series.push({
      // The server files a size sent with no platform under `combined` too: that one is not a sum.
      label: dim === 'combined' && points.at(-1)?.dimension === 'combined' ? BOTH_PHONES : (MOBILE_LABELS[dim] ?? `Mobile, ${dim}`),
      points,
    })
  }
  return series
}

/** The largest file of each part of the code. */
export function largestFileSeries(trends: BundleTrends | undefined): SizeSeries[] {
  if (!trends) return []
  const series: SizeSeries[] = []
  for (const [dim, points] of Object.entries(trends.maxFileLoc)) {
    if (points.length > 0) {
      series.push({
        label: `Largest file in ${dim}`,
        points,
      })
    }
  }
  return series
}
