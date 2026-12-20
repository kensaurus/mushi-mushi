/**
 * FILE: packages/server/src/__tests__/fix-outcome-strata.test.ts
 * PURPOSE: ADR 0134. The Fix offer and fixes that start with no person follow how often fixes for
 *          each kind of report shipped, not the model's own number. Covers the kind of a report,
 *          the two vetoes, the exact binomial bounds, the nightly certification (Bonferroni,
 *          breadth, hysteresis) and the sentences, which never carry a number (ADR 0133).
 */
import { describe, expect, it } from 'vitest'
import {
  STRATA_RULES,
  ambiguousRefusalEvidence,
  certifiedFor,
  spendWideKind,
  spendWideOn,
  certifyStrata,
  cpLower,
  cpUpper,
  diagnosisMethodOf,
  kindWords,
  lookFirstReason,
  lookFirstSentence,
  modelSaidAmbiguous,
  strataMap,
  strataSourceOf,
  type StrataCountRow,
} from '../../supabase/functions/_shared/fix-outcome-strata.ts'

describe('the kind of a report', () => {
  it('reads how it was diagnosed, as the SQL counts do', () => {
    expect(diagnosisMethodOf({ stage2_model: 'claude', stage1_model: 'claude' })).toBe('stage2')
    expect(diagnosisMethodOf({ stage2_analysis: { confidence: 0.7 } })).toBe('stage2')
    expect(diagnosisMethodOf({ stage1_model: 'heuristic', confidence: 0.4 })).toBe('none')
    expect(diagnosisMethodOf({ stage1_model: 'claude-haiku', confidence: 0.96 })).toBe('stage1')
    expect(diagnosisMethodOf({ confidence: 1 })).toBe('rule')
    expect(diagnosisMethodOf({})).toBe('none')
  })

  it('reads where it came from', () => {
    expect(strataSourceOf(null)).toBe('widget')
    expect(strataSourceOf('sdk')).toBe('widget')
    expect(strataSourceOf('api')).toBe('api')
    expect(strataSourceOf('sentry')).toBe('sentry')
    expect(strataSourceOf('cloudwatch')).toBe('alarm')
    expect(strataSourceOf('code_audit')).toBe('check')
    expect(strataSourceOf('ux_scorecard')).toBe('check')
    expect(strataSourceOf('slack')).toBe('other')
  })

  it('Stage 2 under 0.5 is ambiguous; Stage 1 numbers never are', () => {
    expect(modelSaidAmbiguous({ stage2_model: 'm', stage2_analysis: { confidence: 0.49 } })).toBe(true)
    expect(modelSaidAmbiguous({ stage2_model: 'm', stage2_analysis: { confidence: 0.5 } })).toBe(false)
    expect(modelSaidAmbiguous({ stage1_model: 'm', confidence: 0.1 })).toBe(false)
  })
})

describe('exact binomial bounds (Clopper–Pearson)', () => {
  it('matches the 2026-12-08 analysis', () => {
    // Stage 2 × check: 53 of 73 shipped clean; Bonferroni over 9 kinds.
    expect(cpLower(53, 73, 0.1 / 9)).toBeCloseTo(0.59, 2)
    // Stage 2 × Sentry: 16 of 89.
    expect(cpUpper(16, 89, 0.1 / 9)).toBeCloseTo(0.292, 2)
    // Stage 1 × API: 82 of 137.
    expect(cpLower(82, 137, 0.1 / 9)).toBeCloseTo(0.497, 2)
  })

  it('handles the edges', () => {
    expect(cpLower(0, 10, 0.1)).toBe(0)
    expect(cpUpper(10, 10, 0.1)).toBe(1)
    expect(cpLower(0, 0, 0.1)).toBe(0)
    expect(cpUpper(0, 0, 0.1)).toBe(1)
    // One-sided 90% bound for 10 of 10: 0.1^(1/10).
    expect(cpLower(10, 10, 0.1)).toBeCloseTo(0.1 ** 0.1, 4)
    expect(cpLower(5, 10, 0.1)).toBeLessThan(0.5)
    expect(cpUpper(5, 10, 0.1)).toBeGreaterThan(0.5)
  })
})

function rows(method: string, source_kind: string, perProject: Array<[string, number, number]>, extra: Partial<StrataCountRow> = {}): StrataCountRow[] {
  return perProject.map(([project_id, n, shipped_ok]) => ({ method, source_kind, project_id, p_raw: 0.9, recent: true, n, shipped_ok, ...extra }))
}

describe('certifyStrata (the nightly fit)', () => {
  const counts: StrataCountRow[] = [
    ...rows('stage2', 'check', [['a', 31, 24], ['b', 20, 14], ['c', 12, 9], ['d', 10, 6]]),
    ...rows('stage2', 'sentry', [['a', 43, 6], ['b', 30, 6], ['c', 16, 4]]),
    ...rows('stage1', 'check', [['a', 300, 140], ['b', 300, 120], ['c', 247, 102]]),
    ...rows('none', 'check', [['a', 60, 50], ['b', 60, 50], ['c', 60, 50]]),
    ...rows('stage1', 'api', [['a', 10, 9]]),
  ]
  const byKey = new Map(certifyStrata(counts, null, 60).map((r) => [`${r.method}:${r.source_kind}`, r]))

  it('certifies a kind that provably ships more often than not, from several projects', () => {
    const k = byKey.get('stage2:check')!
    expect(k).toMatchObject({ n: 73, shipped_ok: 53, projects: 4, auto_certified: true, spend_certified: true, look_first: false })
    expect(k.lower_bound).toBeGreaterThanOrEqual(STRATA_RULES.tauAuto)
  })

  it('marks a kind that provably ships less than one time in three as look first', () => {
    expect(byKey.get('stage2:sentry')).toMatchObject({ look_first: true, auto_certified: false, spend_certified: false })
  })

  it('a kind between the bars clears spend-down only', () => {
    expect(byKey.get('stage1:check')).toMatchObject({ auto_certified: false, spend_certified: true, look_first: false })
  })

  it('never certifies a report no model read, however often it shipped', () => {
    expect(byKey.get('none:check')).toMatchObject({ auto_certified: false, spend_certified: false })
  })

  it('needs enough reports: too few is stored, never certified', () => {
    expect(byKey.get('stage1:api')).toMatchObject({ n: 10, auto_certified: false, spend_certified: false, look_first: false })
  })

  it('needs breadth: one project over half of a kind is not enough', () => {
    const one = certifyStrata(rows('stage2', 'check', [['a', 80, 70], ['b', 5, 4], ['c', 5, 4]]), null, 60)[0]
    expect(one.top_share).toBeGreaterThan(STRATA_RULES.maxTopShare)
    expect(one.auto_certified).toBe(false)
    const two = certifyStrata(rows('stage2', 'check', [['a', 40, 35], ['b', 40, 35]]), null, 60)[0]
    expect(two.projects).toBe(2)
    expect(two.auto_certified).toBe(false)
  })

  it('keeps a certification until the bound falls more than the hysteresis below the bar', () => {
    // 45 of 80 from three projects: the lower bound (about 0.485) lands just under 0.5.
    const near = rows('stage2', 'check', [['a', 27, 15], ['b', 27, 15], ['c', 26, 15]])
    const fresh = certifyStrata(near, null, 60)[0]
    expect(fresh.lower_bound).toBeLessThan(STRATA_RULES.tauAuto)
    expect(fresh.lower_bound).toBeGreaterThanOrEqual(STRATA_RULES.tauAuto - STRATA_RULES.hysteresis)
    expect(fresh.auto_certified).toBe(false)
    const prev = strataMap([{ method: 'stage2', source_kind: 'check', n: 80, shipped_ok: 60, look_first: false, auto_certified: true, spend_certified: true }])
    expect(certifyStrata(near, prev, 60)[0].auto_certified).toBe(true)
  })

  it('computes the raw number\'s AUC from grouped counts, for monitoring only', () => {
    const groups: StrataCountRow[] = [
      { method: 'stage1', source_kind: 'check', project_id: 'a', p_raw: 0.9, recent: false, n: 10, shipped_ok: 10 },
      { method: 'stage1', source_kind: 'check', project_id: 'b', p_raw: 0.5, recent: false, n: 10, shipped_ok: 0 },
    ]
    expect(certifyStrata(groups, null, 60)[0].praw_auc).toBe(1)
    const flat = certifyStrata([{ ...groups[0], shipped_ok: 5 }, { ...groups[1], shipped_ok: 5 }], null, 60)[0]
    expect(flat.praw_auc).toBe(0.5)
  })

  it('ignores unknown kinds and empty groups', () => {
    expect(certifyStrata([{ method: 'magic', source_kind: 'check', project_id: 'a', p_raw: null, recent: true, n: 5, shipped_ok: 1 }], null, 60)).toEqual([])
    expect(certifyStrata(rows('stage1', 'check', [['a', 0, 0]]), null, 60)).toEqual([])
  })
})

describe('the gates read the stored verdicts', () => {
  const strata = strataMap([
    { method: 'stage2', source_kind: 'check', n: 73, shipped_ok: 53, look_first: false, auto_certified: true, spend_certified: true },
    { method: 'stage1', source_kind: 'sentry', n: 122, shipped_ok: 28, look_first: true, auto_certified: false, spend_certified: false },
  ])

  it('look first: no model, ambiguous, or a kind that rarely ships; missing strata never hold a report back', () => {
    expect(lookFirstReason({ source: 'code_audit', stage1_model: 'heuristic', confidence: 0.4 }, strata)).toBe('not_diagnosed')
    expect(lookFirstReason({ source: 'code_audit', stage2_model: 'm', stage2_analysis: { confidence: 0.3 } }, strata)).toBe('ambiguous')
    expect(lookFirstReason({ source: 'sentry', stage1_model: 'm', confidence: 0.99 }, strata)).toBe('rarely_ships')
    expect(lookFirstReason({ source: 'sentry', stage1_model: 'm', confidence: 0.99 }, null)).toBeNull()
    expect(lookFirstReason({ source: 'code_audit', stage2_model: 'm', stage2_analysis: { confidence: 0.9 } }, strata)).toBeNull()
  })

  it('no-person actions need a certified kind and fail closed', () => {
    const check = { source: 'code_audit', stage2_model: 'm', stage2_analysis: { confidence: 0.6 } }
    expect(certifiedFor(check, strata, 'auto')).toBe(true)
    expect(certifiedFor(check, null, 'auto')).toBe(false)
    expect(certifiedFor({ ...check, stage2_analysis: { confidence: 0.2 } }, strata, 'auto')).toBe(false)
    expect(certifiedFor({ source: 'sentry', stage1_model: 'm' }, strata, 'spend_down')).toBe(false)
  })

  it('the wider spend-down rule takes a kind whose own rate reaches a third, only while it holds (2026-12-15)', () => {
    // The fit of 2026-12-15: rule check 54/155 over 9 apps, Sentry stage1 28/77 over 7, Sentry stage2 16/58.
    const live = strataMap([
      { method: 'rule', source_kind: 'check', n: 155, shipped_ok: 54, projects: 9, look_first: false, auto_certified: false, spend_certified: false },
      { method: 'stage1', source_kind: 'sentry', n: 77, shipped_ok: 28, projects: 7, look_first: false, auto_certified: false, spend_certified: false },
      { method: 'stage2', source_kind: 'sentry', n: 58, shipped_ok: 16, projects: 6, look_first: false, auto_certified: false, spend_certified: false },
    ])
    const modernizer = { source: 'library_modernizer', confidence: 0.7 }
    expect(certifiedFor(modernizer, live, 'spend_down')).toBe(false)
    expect(certifiedFor(modernizer, live, 'spend_down_wide')).toBe(true)
    expect(certifiedFor(modernizer, live, 'auto')).toBe(false)
    expect(certifiedFor({ source: 'sentry', stage1_model: 'm' }, live, 'spend_down_wide')).toBe(true)
    // Under a third stays out, and so does a report Stage 2 called ambiguous.
    expect(certifiedFor({ source: 'sentry', stage2_model: 'm', stage2_analysis: { confidence: 0.8 } }, live, 'spend_down_wide')).toBe(false)
    expect(certifiedFor({ source: 'sentry', stage2_model: 'm', stage2_analysis: { confidence: 0.3 } }, live, 'spend_down_wide')).toBe(false)
    // Too few fixes, or too few apps, are never enough.
    expect(spendWideKind({ method: 'rule', source_kind: 'check', n: 20, shipped_ok: 15, projects: 5, look_first: false, auto_certified: false, spend_certified: false })).toBe(false)
    expect(spendWideKind({ method: 'rule', source_kind: 'check', n: 60, shipped_ok: 40, projects: 2, look_first: false, auto_certified: false, spend_certified: false })).toBe(false)
  })

  it('the time limit lapses on its own and never reaches more than 14 days ahead', () => {
    const now = new Date('2026-12-15T04:00:00Z')
    expect(spendWideOn(now, '2026-12-21T10:03:00Z')).toBe(true)
    expect(spendWideOn(new Date('2026-12-21T10:03:00Z'), '2026-12-21T10:03:00Z')).toBe(false)
    expect(spendWideOn(now, '2099-01-01T00:00:00Z')).toBe(false)
    expect(spendWideOn(now, 'soon')).toBe(false)
    expect(spendWideOn(now, null)).toBe(false)
    expect(spendWideOn(now, '')).toBe(false)
  })

  it('the sentences name what to do and never carry a number (ADR 0133)', () => {
    for (const [reason, source] of [['not_diagnosed', 'sentry'], ['ambiguous', 'api'], ['rarely_ships', 'sentry'], ['rarely_ships', 'code_audit'], ['rarely_ships', null]] as const) {
      const line = lookFirstSentence(reason, source)
      expect(line).toMatch(/Read the evidence before you send a fix\.$/)
      expect(line).not.toMatch(/\d/)
      // The product name is always "Mushi Mushi", never "Mushi" alone.
      expect(line.replace(/Mushi Mushi/g, '')).not.toMatch(/Mushi/)
    }
    expect(lookFirstSentence('rarely_ships', 'sentry')).toContain('Sentry issues')
  })

  it('names a kind of report in words for the autonomy dial', () => {
    expect(kindWords('stage2', 'check')).toBe("Mushi Mushi's own check findings with a deep diagnosis")
    expect(kindWords('stage1', 'widget')).toBe('Reports from your app read by the first check')
  })
})

describe("Stage 2's ambiguous veto, re-measured (ADR 0134, 2026-12-09)", () => {
  const row = (p_raw: number | null, n: number, shipped_ok: number, method = 'stage2'): StrataCountRow =>
    ({ method, source_kind: 'widget', project_id: 'a', p_raw, recent: false, n, shipped_ok })

  it("reproduces the owner's 60-day numbers: 175 of 427 against 3 of 25, upper bound about 31%", () => {
    const e = ambiguousRefusalEvidence([row(0.9, 300, 130), row(0.5, 127, 45), row(0.3, 20, 2), row(0.49, 5, 1)], 60)
    expect(e.confident).toMatchObject({ n: 427, shippedOk: 175, rate: 0.41 })
    expect(e.ambiguous).toMatchObject({ n: 25, shippedOk: 3, rate: 0.12, upper95: 0.312 })
    // Even the confident side's own lower bound sits above the ambiguous upper bound.
    expect(e.confident.lower95).toBeGreaterThan(e.ambiguous.upper95!)
    expect(e.holds).toBe(true)
  })

  it('says drop the veto once the ambiguous upper bound reaches the confident rate', () => {
    const e = ambiguousRefusalEvidence([row(0.9, 100, 40), row(0.2, 10, 3)], 60)
    expect(e.ambiguous.upper95!).toBeGreaterThanOrEqual(0.4)
    expect(e.holds).toBe(false)
  })

  it('reads stage 2 rows with a number only, and is not measured when a side is empty', () => {
    const e = ambiguousRefusalEvidence([row(0.9, 50, 20), row(0.2, 9, 0, 'stage1'), row(null, 9, 0)], 60)
    expect(e.ambiguous).toEqual({ n: 0, shippedOk: 0, rate: null, upper95: null })
    expect(e.holds).toBeNull()
  })
})
