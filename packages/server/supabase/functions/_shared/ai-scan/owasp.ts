/**
 * FILE: packages/server/supabase/functions/_shared/ai-scan/owasp.ts
 * PURPOSE: OWASP Top 10 for LLM Applications ids, 2026 edition (published
 *          2026-08; genai.owasp.org, final files under GenAI-LLM-Top10
 *          2026/final). Since release 8 every AI-scan rule and probe cites the
 *          2026 id with its edition ("LLM03:2026"), because a bare id changes
 *          meaning between editions: LLM06 was Excessive Agency in 2025 and is
 *          Unbounded Consumption in 2026.
 *
 *          Findings stored before release 8 carry bare 2025 ids. Read paths
 *          pass them through owaspIds2026, so every screen shows one edition;
 *          the map below is also the published alias from the 2025 ids.
 *
 *          2026: 01 Prompt Injection, 02 Sensitive Information Disclosure,
 *          03 Excessive Agency, 04 Supply Chain, 05 Data and Model Poisoning,
 *          06 Unbounded Consumption, 07 Misinformation, 08 Hidden Context
 *          Exposure (was System Prompt Leakage), 09 Vector and Embedding
 *          Weaknesses, 10 Improper Output Handling.
 *
 *          Pure and import-free.
 */

/** 2025 id → 2026 id (number only). */
export const OWASP_LLM_2025_TO_2026: Readonly<Record<string, string>> = {
  LLM01: 'LLM01',
  LLM02: 'LLM02',
  LLM03: 'LLM04',
  LLM04: 'LLM05',
  LLM05: 'LLM10',
  LLM06: 'LLM03',
  LLM07: 'LLM08',
  LLM08: 'LLM09',
  LLM09: 'LLM07',
  LLM10: 'LLM06',
}

/**
 * Stored OWASP ids as 2026 ids. A bare "LLMnn" or "LLMnn:2025" (findings from
 * before release 8) is mapped; "LLMnn:2026" and agentic ids (ASI01…) are kept.
 */
export function owaspIds2026(ids: readonly unknown[] | null | undefined): string[] {
  const out: string[] = []
  for (const raw of ids ?? []) {
    if (typeof raw !== 'string') continue
    const m = /^(LLM\d{2})(?::2025)?$/.exec(raw)
    const id = m ? `${OWASP_LLM_2025_TO_2026[m[1]!] ?? m[1]}:2026` : raw
    if (!out.includes(id)) out.push(id)
  }
  return out
}
