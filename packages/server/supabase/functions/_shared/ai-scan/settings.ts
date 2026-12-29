/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/settings.ts
 * PURPOSE: The light part of the AI and agents scan (ADR 0101) that `api-loop`
 *          imports: the report source, open statuses, the rule ids, and the
 *          parsers for an app's overrides and approved MCP tool pins.
 *
 * No scanner here: core.ts (rules and regexes) and record.ts run in the
 * security-check function, so `api-loop` stays under its upload budget.
 * AI_RULE_ID_LIST must equal core.ts's AI_RULE_IDS (ai-scan-record.test.ts).
 */

export const AI_SCAN_SOURCE = 'ai_scan'
export const AI_OPEN_STATUSES = ['new', 'queued', 'pending', 'submitted', 'classified', 'triaged', 'grouped', 'reopened', 'fixing', 'in_progress'] as const
export const AI_MAX_PINS = 500

export const AI_RULE_ID_LIST = [
  'hidden_unicode',
  'remote_code_exec',
  'credential_exfil',
  'credential_read',
  'injection_text',
  'permission_bypass',
  'skill_broken',
  'skill_duplicate',
  'instructions_oversized',
  'agent_autorun_planted',
  'agent_autorun',
  'agent_saved_secret',
  'skill_packed_code',
  'skill_autorun',
  'skills_no_owner',
  'workflow_agent_open',
  'workflow_agent_unchecked',
  'workflow_secrets_elsewhere',
  'mcp_literal_secret',
  'mcp_unpinned',
  'mcp_cleartext',
  'mcp_broad_files',
  'mcp_auto_approve',
  'mcp_toxic_flow',
  'mcp_tool_poisoning',
  'mcp_tool_changed',
  'llm_key_in_client',
  'llm_key_in_source',
  'llm_untrusted_in_system',
  'llm_output_to_sink',
  'llm_tool_exec',
  'llm_secret_in_prompt',
  'llm_unbounded',
] as const

export type AiRuleIdLight = (typeof AI_RULE_ID_LIST)[number]

/** Findings no agent may fix: opening the repo, or loading its skills, is what runs the hidden script. Asked through no-agent.ts. */
export const NO_AGENT_RULES = ['agent_autorun_planted', 'skill_packed_code'] as const satisfies readonly AiRuleIdLight[]

/** Where an instruction a model followed was: typed by the person using the app, or hidden in text the model reads. */
export const INJECTION_KINDS = ['typed', 'hidden'] as const
export type InjectionKind = (typeof INJECTION_KINDS)[number]

export function injectionKinds(v: unknown): InjectionKind[] {
  return Array.isArray(v) ? INJECTION_KINDS.filter((k) => v.includes(k)) : []
}

export interface AiScanOverrides {
  rules?: Partial<Record<AiRuleIdLight, { enabled?: boolean; reason?: string | null }>>
  /** `kinds`: which kinds of instruction the acceptance covers (endpoint probes only; probe-light.ts acceptanceCovers). */
  accepted?: Array<{ key: string; reason: string | null; at?: string | null; kinds?: InjectionKind[] }>
}

export function parseAiOverrides(v: unknown): AiScanOverrides {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const out: AiScanOverrides = {}
  const rules = o.rules && typeof o.rules === 'object' && !Array.isArray(o.rules) ? (o.rules as Record<string, unknown>) : null
  if (rules) {
    out.rules = {}
    for (const id of AI_RULE_ID_LIST) {
      const r = rules[id] as { enabled?: unknown; reason?: unknown } | undefined
      if (r && typeof r === 'object') out.rules[id] = { enabled: r.enabled !== false, reason: typeof r.reason === 'string' ? r.reason.slice(0, 300) : null }
    }
  }
  if (Array.isArray(o.accepted)) {
    out.accepted = (o.accepted as unknown[])
      .filter((a): a is { key: string; reason?: unknown; at?: unknown; kinds?: unknown } => !!a && typeof a === 'object' && typeof (a as { key?: unknown }).key === 'string')
      .slice(0, 500)
      .map((a) => ({ key: a.key.slice(0, 300), reason: typeof a.reason === 'string' ? a.reason.slice(0, 300) : null, at: typeof a.at === 'string' ? a.at.slice(0, 10) : null, ...(injectionKinds(a.kinds).length ? { kinds: injectionKinds(a.kinds) } : {}) }))
  }
  return out
}

/** Approved pins: server:tool → hash. */
export function parsePins(v: unknown): Record<string, string> {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const pins = o.pins && typeof o.pins === 'object' && !Array.isArray(o.pins) ? (o.pins as Record<string, unknown>) : {}
  const out: Record<string, string> = {}
  for (const [k, h] of Object.entries(pins).slice(0, AI_MAX_PINS)) if (typeof h === 'string' && /^[a-f0-9]{16,128}$/.test(h)) out[k.slice(0, 200)] = h
  return out
}

/** The CLI's push, as the route validated it; record.ts rebuilds every finding from the rule table. */
export interface AiPushBody {
  commitSha: string | null
  scanned: { agent_rules: number; mcp_config: number; llm_calls: number }
  complete: { agent_rules: boolean; mcp_config: boolean; llm_calls: boolean }
  modelCallFiles: number
  findings: Array<{ ruleId: string; file: string; line: number; subject: string; message: string }>
  toolHashes: Record<string, string> | null
  notChecked: string[]
}

/** What the push answers with: counts and per-finding states, never file text. */
export interface AiPushResult {
  runId: string | null
  sentence: string
  filed: number
  reopened: number
  closed: number
  toolsToApprove: number
  findings: Array<{ ruleId: string; severity: string; file: string; line: number; state: string; reportId: string | null }>
}
