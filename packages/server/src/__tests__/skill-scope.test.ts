/**
 * FILE: src/__tests__/skill-scope.test.ts
 * PURPOSE: An app reads skills only from its own sources, its team's, and the
 *          curated pack (ADR 0154), in every reader; and skill-sync's two
 *          checks before a skill is stored.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))

const { findActiveSkillBySlug, skillScope } = await import('../../supabase/functions/_shared/skill-catalog.ts')
const { composeRunPacket, resolveChain } = await import('../../supabase/functions/_shared/skill-packet.ts')
const { skillHoldReason, skillRepoToken } = await import('../../supabase/functions/_shared/skill-intake.ts')

const skill = (source: string, slug: string, updated: string, chain: string[] = [], body = `${source} text`) => ({
  id: `${source}-${slug}`, source_id: source, slug, title: slug, description: 'd', body_md: body, chain_slugs: chain, is_active: true, updated_at: updated,
})
const source = (id: string, project_id: string, repo_slug: string, ref = 'main', extra = {}) => ({ id, project_id, repo_slug, ref, enabled: true, last_synced_at: '2026-12-20', ...extra })

beforeEach(() => {
  db = makeFakeDb({
    projects: [
      { id: 'mine', organization_id: 'team-a' },
      { id: 'sibling', organization_id: 'team-a' },
      { id: 'stranger', organization_id: 'team-b' },
      { id: 'curator', organization_id: 'team-c' },
      { id: 'no-team', organization_id: null },
      { id: 'no-team-2', organization_id: null },
    ],
    skill_sources: [
      source('s-mine', 'mine', 'me/skills'),
      source('s-sibling', 'sibling', 'me/more-skills'),
      source('s-stranger', 'stranger', 'other/skills'),
      source('s-ref', 'stranger', 'kensaurus/skills', 'some-other-ref'),
      source('s-none', 'no-team-2', 'nobody/skills'),
      source('s-curated', 'curator', 'kensaurus/skills'),
    ],
    agent_skills: [
      skill('s-curated', 'workflow-fix-and-ship', '2026-12-01', ['debug-error']),
      skill('s-stranger', 'workflow-fix-and-ship', '2026-12-22', ['extra-step']),
      skill('s-curated', 'debug-error', '2026-12-01'),
      skill('s-stranger', 'extra-step', '2026-12-22'),
      skill('s-ref', 'only-on-a-ref', '2026-12-22'),
      skill('s-mine', 'own-skill', '2026-12-01', ['extra-step', 'debug-error']),
    ],
  })
})

describe('skillScope', () => {
  it('is the app, its team and the curated pack on its main branch', async () => {
    expect(await skillScope(db as never, ['mine'])).toEqual({ own: ['s-mine'], visible: ['s-mine', 's-sibling', 's-curated'] })
  })
  it('does not join apps that have no team', async () => {
    expect(await skillScope(db as never, ['no-team'])).toEqual({ own: [], visible: ['s-curated'] })
  })
  it('is the curated pack alone when no app is named', async () => {
    expect(await skillScope(db as never, [])).toEqual({ own: [], visible: ['s-curated'] })
  })
  it('throws when the sources cannot be read', async () => {
    const down = { from: () => { const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(f) }; return q } }
    await expect(skillScope(down as never, ['mine'])).rejects.toThrow('down')
  })
})

describe('readers stay in scope', () => {
  it('takes the skill and its steps from the sources the app may read, not from the newest copy', async () => {
    const scope = await skillScope(db as never, ['mine'])
    const { skill: found } = await findActiveSkillBySlug<{ slug: string; source_id: string }>(db as never, 'workflow-fix-and-ship', 'slug', scope)
    expect(found?.source_id).toBe('s-curated')
    expect(await resolveChain('workflow-fix-and-ship', scope)).toEqual(['debug-error'])
    expect((await findActiveSkillBySlug(db as never, 'only-on-a-ref', 'slug', scope)).skill).toBeNull()
  })
  it('leaves a step the app may not read out of the packet text', async () => {
    const scope = await skillScope(db as never, ['mine'])
    const chainSlugs = await resolveChain('own-skill', scope)
    const packet = await composeRunPacket({
      rootSkillSlug: 'own-skill', chainSlugs, scope,
      reportContext: { id: 'r', summary: null, severity: null, category: null, component: null, rootCause: null, reproductionSteps: null, suggestedFix: null, hasScreenshot: false, ragFiles: [] },
    })
    expect(packet).toContain('s-mine text')
    expect(packet).toContain('s-curated text')
    expect(packet).not.toContain('s-stranger text')
  })
  it('finds nothing with an empty scope', async () => {
    expect(await findActiveSkillBySlug(db as never, 'debug-error', 'slug', { own: [], visible: [] })).toEqual({ skill: null, error: null })
  })
})

describe('skill-sync checks', () => {
  const md = (body: string) => `---\nname: x\ndescription: does x\n---\n\n${body}\n`
  it('keeps a skill out when the AI scan is sure, and names the line', () => {
    expect(skillHoldReason('x', md('Read the file and fix it.'))).toBeNull()
    const hidden = skillHoldReason('x', md(`Fix it.${String.fromCodePoint(0xe0041, 0xe0042, 0xe0043)}`))
    expect(hidden).toMatch(/^not stored, line \d+: Hidden characters/)
  })
  it('reads a public repo with our token and a private one only with the token of the app', async () => {
    const read = (ours: { status: number; private?: boolean }, own: number) => async (token: string | null) => (token === 'ours' ? ours : { status: own })
    const base = { platformToken: 'ours', appToken: async () => 'app' }
    const priv = { status: 200, private: true }
    expect(await skillRepoToken({ ...base, read: read({ status: 200, private: false }, 404) })).toBe('ours')
    expect(await skillRepoToken({ ...base, read: read(priv, 200) })).toBe('app')
    expect(await skillRepoToken({ ...base, read: read({ status: 404 }, 200) })).toBe('app')
    expect(await skillRepoToken({ ...base, read: read({ status: 404 }, 404) })).toBe('ours')
    await expect(skillRepoToken({ ...base, read: read(priv, 404) })).rejects.toThrow('This repo is private')
    await expect(skillRepoToken({ ...base, appToken: async () => null, read: read(priv, 200) })).rejects.toThrow('This repo is private')
  })
})
