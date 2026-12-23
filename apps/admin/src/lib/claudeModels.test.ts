import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ROLE_DEFAULTS,
  ROLE_RECOMMENDED,
  effectiveModelId,
  modelLabel,
  modelOptions,
  recommendedModel,
  type CatalogModel,
  type ClaudeModelLists,
  type LiveModel,
} from './claudeModels'

const live = (id: string, createdAt: string): LiveModel => ({ id, displayName: id, createdAt, line: null })
const cat = (id: string, over: Partial<CatalogModel> = {}): CatalogModel => ({ id, line: id.split('-')[1], current: true, price: null, follows: [], ...over })
// claude-opus-5-7 is invented: no file of the console names it (ADR 0039, amendment 2026-12-23).
const CATALOG = [
  cat('claude-fable-5-2', { price: { input: 8, output: 40 } }),
  cat('claude-haiku-5-5', { price: { input: 0.1, output: 0.5 } }),
  cat('claude-haiku-4-5', { current: false, price: { input: 1, output: 5 } }),
  cat('claude-mythos-5-2'),
  cat('claude-opus-5-7', { price: { input: 4, output: 20 }, follows: ['claude-opus-5-5'] }),
  cat('claude-opus-5-5', { current: false, price: { input: 4, output: 20 } }),
  cat('claude-opus-4-6', { current: false }),
  cat('claude-sonnet-5-5', { price: { input: 2, output: 10 } }),
]
const lists = (models: LiveModel[] = [], catalog: CatalogModel[] | undefined = CATALOG): ClaudeModelLists => ({ source: models.length ? 'live' : 'none', models, catalog })

describe('modelOptions', () => {
  it("lists the newest release of each line first, named from its id, with the server's price", () => {
    const current = modelOptions(lists(), 'claude-sonnet-5-5').filter((o) => o.group === 'current')
    expect(current.map((o) => o.id)).toEqual(['claude-fable-5-2', 'claude-opus-5-7', 'claude-sonnet-5-5', 'claude-haiku-5-5'])
    expect(current[1].label).toBe('Claude Opus 5.7 — agentic coding and knowledge work ($4 / $20)')
    expect(current[3].label).toContain('($0.1 / $0.5)')
  })

  it('shows no price for a model the price list does not have', () => {
    expect(modelOptions(lists(), null).find((o) => o.id === 'claude-opus-4-6')?.label).toBe('Claude Opus 4.6')
  })

  it("lists a line we have no words for only when the app's key has it, or it is the saved one", () => {
    const has = (l: ClaudeModelLists, saved: string | null) => modelOptions(l, saved).some((o) => o.id === 'claude-mythos-5-2')
    expect(has(lists(), null)).toBe(false)
    expect(has(lists([live('claude-mythos-5-2', '2026-11-01T00:00:00Z')]), null)).toBe(true)
    expect(has(lists(), 'claude-mythos-5-2')).toBe(true)
  })

  it('keeps a saved model that is in no list visible as "saved", first', () => {
    expect(modelOptions(lists(), 'claude-mystery-9')[0]).toMatchObject({ id: 'claude-mystery-9', group: 'saved' })
  })

  it('shows a model the key lists before the catalogue does, as new when newer than the lineup', () => {
    const opts = modelOptions(lists([live('claude-opus-5-7', '2026-12-22T00:00:00Z'), live('claude-opus-6', '2027-01-10T00:00:00Z')]), 'claude-opus-5-5')
    expect(opts.find((o) => o.id === 'claude-opus-6')).toMatchObject({ group: 'current', label: 'claude-opus-6 — new' })
  })

  it('keeps a saved older model under its own name when the live list spells it differently', () => {
    const opts = modelOptions(lists([live('claude-haiku-4-5-20251001', '2025-10-01T00:00:00Z'), live('claude-opus-5-7', '2026-12-22T00:00:00Z')]), 'claude-haiku-4-5')
    expect(opts.find((o) => o.id === 'claude-haiku-4-5')).toMatchObject({ group: 'older', label: 'Claude Haiku 4.5 ($1 / $5)' })
  })

  it('with a live list, drops older models the key cannot use', () => {
    const ids = modelOptions(lists([live('claude-opus-5-7', '2026-12-22T00:00:00Z')]), 'claude-opus-5-7').map((o) => o.id)
    expect(ids).not.toContain('claude-opus-4-6')
    expect(ids).toContain('claude-fable-5-2')
  })

  it('before the server answers, offers the defaults and recommendations without prices', () => {
    const opts = modelOptions(null, 'claude-sonnet-5-5')
    expect(opts.map((o) => o.id)).toEqual(expect.arrayContaining([...Object.values(ROLE_DEFAULTS), ...Object.values(ROLE_RECOMMENDED).map((r) => r.id)]))
    expect(opts.some((o) => o.label.includes('$'))).toBe(false)
  })
})

describe('recommendedModel', () => {
  it('moves to the newest release that stands in for the one the reason names', () => {
    expect(recommendedModel('diagnosis', lists())).toEqual({ ...ROLE_RECOMMENDED.diagnosis, id: 'claude-opus-5-7' })
    expect(recommendedModel('judge', lists()).id).toBe('claude-sonnet-5-5')
  })

  it("stays when the new one is dearer, or the app's key cannot use it, or the server has not answered", () => {
    const dearer = CATALOG.map((m) => ({ ...m, follows: [] }))
    expect(recommendedModel('fix', lists([], dearer)).id).toBe('claude-opus-5-5')
    expect(recommendedModel('fix', lists([live('claude-opus-5-5', '2026-09-22T00:00:00Z')])).id).toBe('claude-opus-5-5')
    expect(recommendedModel('fix', null).id).toBe('claude-opus-5-5')
  })
})

describe('modelLabel', () => {
  it('reads the name from the id', () => {
    expect(modelLabel('claude-opus-5-7')).toBe('Claude Opus 5.7')
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Claude Haiku 4.5 (20251001)')
    expect(modelLabel('gpt-6.1-sol')).toBe('gpt-6.1-sol')
  })
})

describe('effectiveModelId', () => {
  it('maps column defaults and retired ids the way the server does', () => {
    expect(effectiveModelId(null, 'diagnosis')).toBe(ROLE_DEFAULTS.diagnosis)
    expect(effectiveModelId('claude-haiku-4-5-20251001', 'quick_check')).toBe('claude-haiku-4-5')
    expect(effectiveModelId('claude-opus-4-1', 'fix')).toBe(ROLE_DEFAULTS.fix)
    expect(effectiveModelId('claude-3-5-sonnet-20241022', 'judge')).toBe(ROLE_DEFAULTS.judge)
    expect(effectiveModelId('claude-opus-5-5', 'diagnosis')).toBe('claude-opus-5-5')
    expect(effectiveModelId('claude-fable-5-1', 'fix')).toBe('claude-fable-5-1')
  })
})

describe('recommendations', () => {
  // The server prices calls from the shared catalog; KNOWN_MODEL_IDS in
  // _shared/llm-cost.ts is the list of models it knows how to call.
  const known = readFileSync(resolve(__dirname, '../../../../packages/server/supabase/functions/_shared/llm-cost.ts'), 'utf8')

  it('recommend and default only models the server knows', () => {
    for (const id of [...Object.values(ROLE_DEFAULTS), ...Object.values(ROLE_RECOMMENDED).map((r) => r.id)]) {
      expect(known.includes(`'${id}',`), `${id} in KNOWN_MODEL_IDS`).toBe(true)
    }
  })

  it('state no price: a price comes from the server', () => {
    for (const r of Object.values(ROLE_RECOMMENDED)) expect(r.why).not.toMatch(/\$|\bhalf\b|\btwice\b|\btenth\b/)
  })

  it('never recommend the diagnosis model as its own judge', () => {
    expect(ROLE_RECOMMENDED.judge.id).not.toBe(ROLE_RECOMMENDED.diagnosis.id)
  })

  it('give every recommendation a reason and an https source with a read date', () => {
    for (const r of Object.values(ROLE_RECOMMENDED)) {
      expect(r.why.length).toBeGreaterThan(40)
      expect(r.sources.length).toBeGreaterThan(0)
      for (const s of r.sources) {
        expect(s.href).toMatch(/^https:\/\//)
        expect(s.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      }
    }
  })
})
