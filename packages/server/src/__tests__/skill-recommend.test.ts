/**
 * FILE: skill-recommend.test.ts
 * PURPOSE: The per-report skill recommender is a sieve (_shared/skill-recommend.ts).
 *          A report gets a skill only when the vector match clears the floor and
 *          stands a margin clear of the runner-up, otherwise nothing. There is no
 *          keyword default. Every decision stores its meta (path, similarities,
 *          bar used, candidates) in the same write as the list, so the bar can be
 *          re-tuned. Before 2026-12-06 the bar was 0.65, which the embedding model
 *          never reaches, so nearly every report got the `debug-error` default.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SKILL_REC_EMBEDDING_MODEL,
  SKILL_REC_FLOOR,
  SKILL_REC_MARGIN,
  decideSkillRecommendation,
  recommendSkills,
  type SkillCandidate,
} from '../../supabase/functions/_shared/skill-recommend.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

function cand(slug: string, similarity: number): SkillCandidate {
  return { slug, title: `Title ${slug}`, description: `Does ${slug} things. More detail.`, similarity }
}

interface Update {
  table: string
  values: Record<string, unknown>
  id: string
}

/**
 * A fake service client. `match_skills_in_sources` filters by the threshold it is
 * given, like the SQL does, and the catalog answers findActiveSkillBySlug's
 * query chain, so a keyword fallback would find its `debug-error` row.
 */
function fakeDb(opts: { matches?: SkillCandidate[]; rpcError?: string; updateError?: string } = {}) {
  const updates: Update[] = []
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
  const catalog = [cand('debug-error', 0), cand('workflow-fix-and-ship', 0), cand('audit-performance', 0)]
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args })
      if (opts.rpcError) return { data: null, error: { message: opts.rpcError } }
      const threshold = Number(args.match_threshold ?? 0.65)
      const count = Number(args.match_count ?? 5)
      const data = (opts.matches ?? [])
        .filter((m) => m.similarity >= threshold)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, count)
      return { data, error: null }
    },
    from: (table: string) => {
      if (table === 'reports') {
        return {
          update: (values: Record<string, unknown>) => ({
            eq: async (_col: string, id: string) => {
              updates.push({ table, values, id })
              return { error: opts.updateError ? { message: opts.updateError } : null }
            },
          }),
        }
      }
      if (table === 'agent_skills') {
        let slug: string | null = null
        const chain = {
          select: () => chain,
          eq: (col: string, v: unknown) => {
            if (col === 'slug') slug = String(v)
            return chain
          },
          limit: async () => ({ data: catalog.filter((c) => c.slug === slug), error: null }),
        }
        return chain
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
  return { db: db as never, updates, rpcCalls }
}

const CLASSIFICATION = {
  category: 'bug',
  severity: 'high',
  summary: 'Checkout button does nothing',
  component: 'CheckoutButton',
  rootCause: 'onClick handler not bound',
}

async function run(opts: Parameters<typeof fakeDb>[0] & { embedFails?: boolean; scopeFails?: boolean } = {}) {
  const fake = fakeDb(opts)
  const embed = async () => {
    if (opts.embedFails) throw new Error('No OpenAI key configured')
    return [0.1, 0.2, 0.3]
  }
  let thrown: unknown = null
  try {
    await recommendSkills({
      db: fake.db,
      embed,
      reportId: 'report-1',
      sourceIds: async () => {
        if (opts.scopeFails) throw new Error('skill scope: down')
        return ['src-own']
      },
      classification: CLASSIFICATION,
      now: () => new Date('2026-12-06T00:00:00Z'),
    })
  } catch (err) {
    thrown = err
  }
  const reportWrites = fake.updates.filter((u) => u.table === 'reports')
  const last = reportWrites.at(-1)?.values ?? {}
  return { ...fake, reportWrites, skills: last.recommended_skills, meta: last.recommended_skills_meta as Record<string, unknown> | undefined, thrown }
}

describe('the bar is calibrated to what the embedding model reaches', () => {
  it('the floor sits between the measured median (0.395) and best (0.473) match, not at an unreachable 0.65', () => {
    expect(SKILL_REC_FLOOR).toBeGreaterThan(0.395)
    expect(SKILL_REC_FLOOR).toBeLessThan(0.473)
  })
  it('the margin is a real separation: above the median top-vs-runner-up gap (0.008), below the largest (0.097)', () => {
    expect(SKILL_REC_MARGIN).toBeGreaterThan(0.008)
    expect(SKILL_REC_MARGIN).toBeLessThan(0.097)
  })
})

describe('below the bar there is no recommendation', () => {
  it('a typical report (best match 0.40, the measured median) gets nothing, not debug-error', async () => {
    const r = await run({ matches: [cand('audit-ux', 0.4), cand('debug-error', 0.37), cand('enhance-web-ui', 0.33)] })
    expect(r.thrown).toBeNull()
    expect(r.skills).toEqual([])
    expect(r.meta).toMatchObject({ path: 'none', reason: 'below_floor', top_similarity: 0.4, second_similarity: 0.37 })
  })

  it('an empty catalog gets nothing and says so', async () => {
    const r = await run({ matches: [] })
    expect(r.skills).toEqual([])
    expect(r.meta).toMatchObject({ path: 'none', reason: 'no_candidates', top_similarity: null, second_similarity: null })
  })

  it('the RPC is asked for the nearest 5 unfiltered, so the bar lives in one place', async () => {
    const r = await run({ matches: [cand('audit-ux', 0.4)] })
    expect(r.rpcCalls).toHaveLength(1)
    expect(r.rpcCalls[0].fn).toBe('match_skills_in_sources')
    expect(r.rpcCalls[0].args.match_count).toBe(5)
    expect(r.rpcCalls[0].args.source_ids).toEqual(['src-own'])
    expect(Number(r.rpcCalls[0].args.match_threshold)).toBeLessThanOrEqual(0)
  })
})

describe('margin rule', () => {
  it('a best match tied with the runner-up is not picked alone; the pair is picked when it stands clear of the rest', async () => {
    const r = await run({ matches: [cand('audit-performance', 0.47), cand('debug-error', 0.465), cand('audit-ux', 0.41)] })
    // 0.47 leads 0.465 by 0.005 (< margin); 0.465 clears the floor and leads 0.41 by 0.055.
    expect((r.skills as Array<{ slug: string }>).map((s) => s.slug)).toEqual(['audit-performance', 'debug-error'])
    expect(r.meta).toMatchObject({ path: 'vector', reason: 'cleared', picked: 2 })
  })

  it('a best match tied with several close skills gets nothing (within_margin)', async () => {
    const r = await run({ matches: [cand('a-skill', 0.47), cand('b-skill', 0.465), cand('c-skill', 0.46), cand('d-skill', 0.455), cand('e-skill', 0.45)] })
    expect(r.skills).toEqual([])
    expect(r.meta).toMatchObject({ path: 'none', reason: 'within_margin', top_similarity: 0.47, second_similarity: 0.465 })
  })

  it('a best match that clears the floor and the margin is recommended alone', async () => {
    const r = await run({ matches: [cand('audit-performance', 0.47), cand('debug-error', 0.44), cand('audit-ux', 0.43)] })
    expect(r.skills).toEqual([
      { slug: 'audit-performance', title: 'Title audit-performance', rationale: 'Does audit-performance things.' },
    ])
    expect(r.meta).toMatchObject({ path: 'vector', reason: 'cleared', picked: 1 })
  })

  it('never more than 3, and a group member below the floor is never picked', () => {
    const close = [cand('a', 0.47), cand('b', 0.466), cand('c', 0.462), cand('d', 0.4)]
    expect(decideSkillRecommendation(close).picked.map((c) => c.slug)).toEqual(['a', 'b', 'c'])
    const fourClose = [cand('a', 0.47), cand('b', 0.466), cand('c', 0.462), cand('d', 0.458), cand('e', 0.3)]
    expect(decideSkillRecommendation(fourClose).picked).toEqual([])
    const tailBelowFloor = [cand('a', 0.43), cand('b', 0.425), cand('c', 0.41), cand('d', 0.3)]
    // b clears the floor and stands 0.015 over c: not enough; c is below the floor.
    expect(decideSkillRecommendation(tailBelowFloor)).toMatchObject({ picked: [], reason: 'within_margin' })
  })

  it('a lone candidate has no runner-up to be confused with and only needs the floor', () => {
    expect(decideSkillRecommendation([cand('only', 0.45)]).picked.map((c) => c.slug)).toEqual(['only'])
    expect(decideSkillRecommendation([cand('only', 0.41)])).toMatchObject({ picked: [], reason: 'below_floor' })
  })
})

describe('the decision is recorded', () => {
  it('meta carries path, similarities, the bar used, the model and the top 5 candidates', async () => {
    const r = await run({
      matches: [cand('f-skill', 0.31), cand('audit-performance', 0.47123456), cand('debug-error', 0.44), cand('c', 0.43), cand('d', 0.42), cand('e', 0.4)],
    })
    expect(r.meta).toEqual({
      version: 1,
      path: 'vector',
      reason: 'cleared',
      model: SKILL_REC_EMBEDDING_MODEL,
      floor: SKILL_REC_FLOOR,
      margin: SKILL_REC_MARGIN,
      top_similarity: 0.4712,
      second_similarity: 0.44,
      picked: 1,
      candidates: [
        { slug: 'audit-performance', similarity: 0.4712 },
        { slug: 'debug-error', similarity: 0.44 },
        { slug: 'c', similarity: 0.43 },
        { slug: 'd', similarity: 0.42 },
        { slug: 'e', similarity: 0.4 },
      ],
      decided_at: '2026-12-06T00:00:00.000Z',
    })
  })
})

describe('failures recommend nothing and say why', () => {
  it('an embedding failure records embedding_failed and no recommendation, without calling the RPC', async () => {
    const r = await run({ embedFails: true, matches: [cand('audit-performance', 0.47)] })
    expect(r.thrown).toBeNull()
    expect(r.rpcCalls).toHaveLength(0)
    expect(r.skills).toEqual([])
    expect(r.meta).toMatchObject({ path: 'embedding_failed', reason: 'embedding_failed', top_similarity: null, candidates: [] })
    expect(String(r.meta?.error)).toContain('No OpenAI key configured')
  })

  it('a match RPC error records match_failed, not a below-bar "none"', async () => {
    const r = await run({ rpcError: 'function match_skills_in_sources does not exist' })
    expect(r.skills).toEqual([])
    expect(r.meta).toMatchObject({ path: 'match_failed', reason: 'match_failed' })
  })

  it('a failed write is raised to the caller, never retried without the meta', async () => {
    const r = await run({ matches: [cand('audit-performance', 0.47)], updateError: 'column "recommended_skills_meta" does not exist' })
    expect(r.thrown).toBeInstanceOf(Error)
    expect(r.reportWrites).toHaveLength(1)
  })
})

describe('recommended_skills is never written without its meta', () => {
  it('every write to reports in every path carries both columns, once', async () => {
    const paths = await Promise.all([
      run({ matches: [cand('audit-performance', 0.47), cand('debug-error', 0.44)] }),
      run({ matches: [cand('audit-ux', 0.4)] }),
      run({ matches: [] }),
      run({ embedFails: true }),
      run({ rpcError: 'boom' }),
    ])
    for (const r of paths) {
      expect(r.reportWrites).toHaveLength(1)
      expect(Object.keys(r.reportWrites[0].values).sort()).toEqual(['recommended_skills', 'recommended_skills_meta'])
      expect(r.reportWrites[0].id).toBe('report-1')
    }
  })

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(p)
      return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : []
    })
  }

  it('only _shared/skill-recommend.ts writes recommended_skills, and it writes the meta beside it', () => {
    const writers = sourceFiles(FUNCTIONS)
      .filter((f) => /\brecommended_skills\s*:/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(FUNCTIONS, f).split('\\').join('/'))
    expect(writers).toEqual(['_shared/skill-recommend.ts'])
    const src = readFileSync(join(FUNCTIONS, '_shared/skill-recommend.ts'), 'utf8')
    expect(src).toMatch(/recommended_skills:\s*skills,\s*recommended_skills_meta:\s*recorded/)
  })

  it('classify-report has no keyword fallback left', () => {
    const src = readFileSync(join(FUNCTIONS, 'classify-report/index.ts'), 'utf8')
    expect(src).not.toMatch(/recommendByKeyword|categorySkillMap|Default recommendation for/)
    expect(src).toMatch(/from '\.\.\/_shared\/skill-recommend\.ts'|import\('\.\.\/_shared\/skill-recommend\.ts'\)/)
  })
})
