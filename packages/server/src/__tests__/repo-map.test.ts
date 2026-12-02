/**
 * FILE: packages/server/src/__tests__/repo-map.test.ts
 * PURPOSE: The fix agent's repo map (2026-12-02, B2). A bug often lives in a
 *          file that quotes nothing the user saw: the checkout form throws,
 *          but the wrong total comes from the pricing helper it imports.
 *          These tests pin that the import graph brings that file into the
 *          first eight candidates (the files read in full), that common
 *          imports (Button, format helpers) do not crowd it out, and that
 *          the map section stays inside the full-file budget.
 */
import { describe, expect, it } from 'vitest'
import {
  buildFullFileContext,
  rankContextCandidates,
  type CandidateSources,
  type ContextCandidate,
} from '../../supabase/functions/_shared/fix-context.ts'
import {
  personalizedPageRank,
  rankRepoMap,
  renderRepoMap,
  withRepoMapNeighbours,
  type RepoGraph,
} from '../../supabase/functions/_shared/repo-map.ts'

/** A small shop app: 30 pages and components, shared UI, hooks and lib helpers. */
function shopFixture(): { graph: RepoGraph; bug: string } {
  const imports: Array<[string, string]> = []
  const ui = ['src/components/ui/Button.tsx', 'src/components/ui/Card.tsx', 'src/components/ui/Input.tsx']
  const lib = ['src/lib/format.ts', 'src/lib/api.ts', 'src/lib/analytics.ts']
  const bug = 'src/lib/pricing/computeTotal.ts'
  const features = ['cart', 'catalog', 'account', 'orders', 'search', 'wishlist', 'reviews', 'checkout']
  const files = new Set<string>([...ui, ...lib, bug, 'src/lib/pricing/currency.ts'])
  for (const f of features) {
    for (const part of ['Page', 'List', 'Item', 'Panel']) {
      const file = `src/components/${f}/${f[0].toUpperCase()}${f.slice(1)}${part}.tsx`
      files.add(file)
      // Every component uses the shared UI and the format helper.
      for (const u of ui) imports.push([file, u])
      imports.push([file, 'src/lib/format.ts'])
      imports.push([file, 'src/lib/analytics.ts'])
      if (part === 'Page') imports.push([file, 'src/lib/api.ts'])
    }
    files.add(`src/hooks/use${f[0].toUpperCase()}${f.slice(1)}.ts`)
  }
  // Checkout: the form (the stack frame) imports the pricing helper, the error banner and a hook.
  const form = 'src/components/checkout/CheckoutForm.tsx'
  files.add(form)
  files.add('src/components/checkout/CheckoutError.tsx')
  files.add('src/pages/checkout.tsx')
  files.add('locales/en.json')
  files.add('tests/checkout.spec.ts')
  files.add('docs/checkout.md')
  for (const u of ui) imports.push([form, u])
  imports.push([form, 'src/lib/format.ts'])
  imports.push([form, 'src/hooks/useCheckout.ts'])
  imports.push([form, 'src/components/checkout/CheckoutError.tsx'])
  imports.push([form, bug])
  imports.push(['src/components/cart/CartPanel.tsx', bug])
  imports.push([bug, 'src/lib/pricing/currency.ts'])
  imports.push(['src/pages/checkout.tsx', form])
  imports.push(['tests/checkout.spec.ts', form])
  const paths = [...files].sort()
  const at = new Map(paths.map((p, i) => [p, i]))
  return { graph: { paths, edges: imports.flatMap(([a, b]) => [at.get(a)!, at.get(b)!]) }, bug }
}

/** The evidence a report gives: one literal in four files, one stack frame, eight loose RAG hits. */
function checkoutEvidence(): CandidateSources {
  const literal = 'Total must be positive'
  return {
    literalHits: new Map([
      ['src/components/checkout/CheckoutError.tsx', [literal]],
      ['locales/en.json', [literal]],
      ['tests/checkout.spec.ts', [literal]],
      ['docs/checkout.md', [literal]],
    ]),
    framePaths: ['src/components/checkout/CheckoutForm.tsx'],
    rag: [
      'src/components/cart/CartPanel.tsx',
      'src/components/orders/OrdersList.tsx',
      'src/components/account/AccountPage.tsx',
      'src/lib/api.ts',
      'src/components/ui/Card.tsx',
      'src/components/search/SearchPanel.tsx',
      'src/components/wishlist/WishlistItem.tsx',
      'src/components/reviews/ReviewsPanel.tsx',
    ].map((filePath, i) => ({ filePath, preview: '', similarity: 0.55 - i * 0.03 })),
  }
}

const rankOf = (cands: readonly ContextCandidate[], path: string) => {
  const i = cands.findIndex((c) => c.path === path)
  return i === -1 ? null : i + 1
}

describe('repo map ranking (fixture measurement)', () => {
  it('brings the imported helper with no literals into the first eight files', () => {
    const { graph, bug } = shopFixture()
    const evidence = rankContextCandidates(checkoutEvidence())
    // Without the map the helper is not a candidate at all.
    expect(rankOf(evidence, bug)).toBeNull()

    const withMap = withRepoMapNeighbours(evidence, rankRepoMap(graph, evidence))
    const rank = rankOf(withMap, bug)
    expect(rank).not.toBeNull()
    expect(rank!).toBeLessThanOrEqual(8)
    // Right after the literal and stack-frame files: CheckoutError, en.json, CheckoutForm.
    expect(rank).toBe(4)
    expect(withMap[rank! - 1].neighbourOf).toEqual({ path: 'src/components/checkout/CheckoutForm.tsx', relation: 'imported by' })
  })

  it('ranks a rarely imported helper above the Button every component imports', () => {
    const { graph, bug } = shopFixture()
    const ranking = rankRepoMap(graph, rankContextCandidates(checkoutEvidence()))
    const pos = (p: string) => ranking.ranked.findIndex((r) => r.path === p)
    expect(pos(bug)).toBeGreaterThanOrEqual(0)
    expect(pos(bug)).toBeLessThan(pos('src/components/ui/Button.tsx'))
    expect(pos(bug)).toBeLessThan(pos('src/lib/format.ts'))
    expect(ranking.ranked[0].path).toBe(bug)
  })

  it('never adds tests, docs or another repo\'s files', () => {
    const { graph } = shopFixture()
    const evidence = rankContextCandidates(checkoutEvidence())
    const ranking = rankRepoMap(graph, evidence, (p) => (p.startsWith('src/hooks/') ? 'other' : 'target'))
    expect(ranking.ranked.some((r) => r.path.startsWith('src/hooks/'))).toBe(false)
    expect(ranking.ranked.some((r) => r.path.startsWith('tests/') || r.path.endsWith('.md'))).toBe(false)
  })
})

describe('repo map with only RAG hits', () => {
  it('keeps every neighbour below the best RAG match', () => {
    const { graph } = shopFixture()
    const rag = checkoutEvidence().rag
    const evidence = rankContextCandidates({ literalHits: new Map(), framePaths: [], rag })
    const ranking = rankRepoMap(graph, evidence)
    expect(ranking.ranked.length).toBeGreaterThan(0)
    const withMap = withRepoMapNeighbours(evidence, ranking)
    // The best RAG hit stays first; no neighbour outranks it.
    expect(withMap[0].path).toBe(rag[0].filePath)
    for (const c of withMap) {
      if (c.ragSimilarity == null) expect(c.repoMapScore!).toBeLessThan(rag[0].similarity)
    }
  })
})

describe('personalizedPageRank', () => {
  it('is empty without seeds in the graph, and sums to about one with them', () => {
    const graph: RepoGraph = { paths: ['a', 'b', 'c'], edges: [0, 1, 1, 2] }
    expect(personalizedPageRank(graph, new Map([['zzz', 1]])).size).toBe(0)
    const pr = personalizedPageRank(graph, new Map([['a', 1]]))
    const total = [...pr.values()].reduce((s, v) => s + v, 0)
    expect(total).toBeGreaterThan(0.99)
    expect(total).toBeLessThan(1.01)
    expect(pr.get('b')!).toBeGreaterThan(pr.get('c')!)
  })

  it('handles a 5,000-file graph quickly', () => {
    const n = 5000
    const edges: number[] = []
    for (let i = 1; i < n; i++) edges.push(i, Math.floor(i / 3), i, (i * 7) % n)
    const graph: RepoGraph = { paths: Array.from({ length: n }, (_, i) => `f${i}.ts`), edges }
    const t = performance.now()
    personalizedPageRank(graph, new Map([['f10.ts', 1], ['f4000.ts', 2]]))
    expect(performance.now() - t).toBeLessThan(1500)
  })
})

describe('repo map section', () => {
  it('lists connected files with signatures, skips files read in full, and stays in its byte cap', () => {
    const { graph, bug } = shopFixture()
    const ranking = rankRepoMap(graph, rankContextCandidates(checkoutEvidence()))
    const sigs = new Map([[bug, ['export function computeTotal(items: Item[], discount: number): number']]])
    const text = renderRepoMap(ranking, sigs, new Set())
    expect(text).toContain('Repo map:')
    expect(text).toContain(`${bug} (imported by src/components/checkout/CheckoutForm.tsx)`)
    expect(text).toContain('  export function computeTotal(items: Item[], discount: number): number')
    expect(renderRepoMap(ranking, sigs, new Set([bug]))).not.toContain(bug)
    expect(new TextEncoder().encode(renderRepoMap(ranking, sigs, new Set(), 400)).length).toBeLessThanOrEqual(400)
    expect(renderRepoMap({ ranked: [], via: new Map(), maxBoost: 1.5 }, sigs, new Set())).toBe('')
  })

  it('comes out of the full-file budget and is appended to the context', async () => {
    const files = new Map([
      ['src/a.ts', 'a'.repeat(950)],
      ['src/b.ts', 'b'.repeat(950)],
    ])
    const cands: ContextCandidate[] = [...files.keys()].map((path) => ({
      path,
      literals: [],
      inStack: true,
      ragSimilarity: null,
      previews: [],
    }))
    const read = async (p: string) => ({ kind: 'exists' as const, contents: files.get(p)! })
    const map = 'Repo map: files connected by imports\n' + 'x'.repeat(400)
    // 2,000 total: without the map both files fit (1,900); the map may take
    // a tenth (200), and then the second file goes over.
    const without = await buildFullFileContext(cands, read, { maxTotalBytes: 2_000 })
    expect(without.outcomes.map((o) => o.shown)).toEqual(['full', 'full'])
    expect(without.repoMapBytes).toBe(0)
    const seen: string[][] = []
    const withMap = await buildFullFileContext(cands, read, {
      maxTotalBytes: 2_000,
      repoMap: (exclude, maxBytes) => {
        seen.push([...exclude])
        return map.slice(0, maxBytes)
      },
    })
    expect(seen).toEqual([['src/a.ts', 'src/b.ts']])
    expect(withMap.repoMapBytes).toBe(200)
    expect(withMap.outcomes[1].shown).not.toBe('full')
    expect(withMap.text.endsWith(map.slice(0, 200))).toBe(true)
  })
})
