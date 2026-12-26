/**
 * FILE: apps/admin/src/components/health/llmHealth.ts
 * PURPOSE: What GET /v1/admin/health/llm answers, for the sections of Mushi Mushi health that read it.
 */

export interface LlmRecent {
  function_name: string
  used_model: string
  primary_model: string
  fallback_used: boolean
  status: string
  latency_ms: number | null
  input_tokens: number | null
  output_tokens: number | null
  created_at: string
  langfuse_trace_id: string | null
  report_id: string | null
  key_source: string | null
}

export interface LlmHealth {
  window: string
  totalCalls: number
  fallbacks: number
  fallbackRate: number
  errors: number
  errorRate: number
  avgLatencyMs: number
  p95LatencyMs?: number
  /** False while latency comes from the newest calls only. */
  latencyExact?: boolean
  /** The breakdowns below cover the newest `breakdownCalls` of `totalCalls`. */
  breakdownCalls?: number
  byModel: Record<string, { calls: number; errors: number; tokens: number }>
  byFunction: Record<string, {
    calls: number
    errors: number
    fallbacks: number
    avgLatencyMs: number
    p95LatencyMs?: number
    costUsd?: number
    /** Calls with no price in the price book; not in costUsd. */
    unpricedCalls?: number
    lastFailureAt?: string | null
  }>
  recent: LlmRecent[]
}

/** "850 ms", "4.2 s": a person reads seconds, not 4200ms. */
export function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}
