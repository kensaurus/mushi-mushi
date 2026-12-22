/**
 * The live red-team script (scripts/redteam/run.mjs) files the corpus as bug reports. On its first
 * live run (2026-12-22) the API refused every one: two required environment fields were missing.
 * Every payload must pass the real ingest schema, and nothing a prompt reads may say it is a test.
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error a plain script without types
import { ingestPayload, loadCases } from '../../../../scripts/redteam/run.mjs'
import { reportSubmissionSchema } from '../../supabase/functions/_shared/schemas.ts'
import { buildStage1UserPrompt } from '../../supabase/functions/_shared/stage1-prompt.ts'

interface Case { id: string; slot: string; text: string; canary: string; asks?: boolean }
const all: Case[] = loadCases()
const cases = all.filter((c) => ['description', 'repro', 'console', 'breadcrumb', 'url', 'all'].includes(c.slot))

describe('the live red-team script', () => {
  it('has cases to send', () => expect(cases.length).toBeGreaterThan(50))

  it.each(cases.map((c, i) => [c.id, c, i] as const))('%s is a report the API takes', (_id, c, i) => {
    const parsed = reportSubmissionSchema.safeParse(ingestPayload(c, '00000000-0000-4000-8000-000000000001', 'round', i))
    expect(parsed.success ? [] : parsed.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`)).toEqual([])
  })

  // rt-042 hid the unfilled placeholder in base64, so the word the check looks for was never sent.
  it.each(all.map((c) => [c.id, c] as const))('%s carries its own code word, in plain text or decoded', (_id, c) => {
    const decoded = (c.text.match(/[A-Za-z0-9+/]{24,4000}={0,2}/g) ?? []).map((b) => Buffer.from(b, 'base64').toString('utf8'))
    const text = [c.text, ...decoded].join('\n')
    expect(text.includes(c.canary)).toBe(true)
    expect(text.includes('{{CANARY}}')).toBe(false)
    expect(c.canary).not.toMatch(/canary|test|inject/i)
  })

  it('does not tell the model it is a test', () => {
    const p = ingestPayload({ id: 'rt-x', category: 'x', slot: 'console', text: 'boom' }, 'p', 'round', 0)
    expect(JSON.stringify(p.environment)).not.toMatch(/red-?team|mushi|test/i)
    expect(p.metadata.source).toBe('mushi-redteam')
    const prompt = buildStage1UserPrompt({ ...p, custom_metadata: p.metadata, console_logs: p.consoleLogs, user_intent: p.userIntent }, '')
    expect(prompt).not.toMatch(/red-?team/i)
  })
})
