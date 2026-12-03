/**
 * scripts/cost-import.test.mjs — the cost importer's arithmetic (ADR 0098).
 * Run: node --test scripts/cost-import.test.mjs. Every figure is made up.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { billCsv, clampLine, parseArgs, quantiles, run, splitByWeight, supabaseOrgCost } from './cost-import.mjs'
import { normaliseModel, priceTokens } from './lib/model-prices.mjs'

test('median and p90 use the nearest rank', () => {
  assert.deepEqual(quantiles([5, 1, 3, 2, 4, 6, 7, 8, 9, 10]), { median: 5, p90: 9, n: 10 })
  assert.deepEqual(quantiles([]), { median: null, p90: null, n: 0 })
})

test('a shared total splits by weight, and evenly when nothing was measured', () => {
  assert.deepEqual(splitByWeight(30, { a: 1, b: 2 }), { a: 10, b: 20 })
  assert.deepEqual(splitByWeight(30, { a: 0, b: 0, c: 0 }), { a: 10, b: 10, c: 10 })
})

test('a Supabase org pays its plan once and compute above the credit', () => {
  // Pro $25 over two projects; Micro $10 + Small $15 = $25 compute, $10 credit → $15 over.
  const c = supabaseOrgCost('pro', { r1: 10, r2: 15 })
  assert.equal(Math.round(c.r1.usd * 100) / 100, 12.5 + 6)
  assert.equal(Math.round(c.r2.usd * 100) / 100, 12.5 + 9)
  assert.match(c.r1.formula, /\$25 pro plan ÷ 2 projects/)
  assert.equal(supabaseOrgCost('free', { r1: 10 }).r1.usd, 0)
})

test('tokens are priced from the list, and an unknown model is not guessed', () => {
  assert.equal(normaliseModel('anthropic/Claude-Haiku-4.5-20251001'), 'claude-haiku-4-5')
  assert.equal(priceTokens('claude-haiku-4-5', 1_000_000, 1_000_000), 1 + 5)
  assert.equal(priceTokens('some-tts-voice', 10, 10), null)
})

test('the bill CSV has the columns the generic bill import reads', () => {
  const csv = billCsv([{ date: '2026-01-02', service: 'github:actions_linux', cost: 1.234567891, quantity: 100, unit: 'Minutes', app: 'demo, app' }])
  const [head, row] = csv.split('\n')
  assert.equal(head, 'date,service,cost,quantity,unit,currency,app')
  assert.equal(row, '2026-01-02,github:actions_linux,1.234568,100,Minutes,USD,"demo, app"')
})

test('lines are kept inside the route limits', () => {
  const l = clampLine({ label: 'x'.repeat(200), formula: 'y'.repeat(900) })
  assert.equal(l.label.length, 120)
  assert.equal(l.formula.length, 500)
})

test('a dry run builds lines from the config and the sources, and posts nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-import-'))
  const sources = join(dir, 'sources.json')
  const config = join(dir, 'config.json')
  writeFileSync(sources, JSON.stringify({ apps: [{ projectId: '00000000-0000-4000-8000-000000000001', name: 'Demo', slug: 'demo', repo: null, supabaseRef: null, sentry: null }] }))
  writeFileSync(config, JSON.stringify({ fixed: [
    { app: 'demo', component: 'domain', vendor: 'registrar', label: 'Domain', monthlyUsd: 1.5, formula: '$18 a year ÷ 12' },
    { app: 'not-in-team', component: 'domain', vendor: 'registrar', label: 'Domain', monthlyUsd: 9 },
    { component: 'crawler', vendor: 'crawler', label: 'Crawler plan', monthlyUsd: 16 },
  ] }))
  const r = await run(parseArgs(['--org', '00000000-0000-4000-8000-0000000000aa', '--config', config, '--sources', sources, '--only', 'fixed', '--dry-run']), { now: new Date('2026-01-31T00:00:00Z') })
  assert.equal(r.posted, false)
  assert.equal(r.lines.length, 2)
  assert.deepEqual(r.lines.map((l) => [l.projectId, l.component, l.monthlyUsd]), [['00000000-0000-4000-8000-000000000001', 'domain', 1.5], [null, 'crawler', 16]])
  assert.equal(r.lines[0].asOf, '2026-01-31T00:00:00.000Z')
})

test('an unknown argument stops the run', () => {
  assert.throws(() => parseArgs(['--nope']), /Unknown argument/)
})

test('a shared Supabase project is split by bytes, the bytes no app claims stay a team line, and an unseen project is named', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-import-'))
  const sources = join(dir, 'sources.json')
  const config = join(dir, 'config.json')
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`
  writeFileSync(sources, JSON.stringify({ apps: [
    { projectId: id(1), name: 'A', slug: 'a', supabaseRef: 'sharedrefaaaaaaaaaaa' },
    { projectId: id(2), name: 'B', slug: 'b', supabaseRef: 'sharedrefaaaaaaaaaaa' },
    { projectId: id(3), name: 'C', slug: 'c', supabaseRef: 'ownrefbbbbbbbbbbbbbb' },
    { projectId: id(4), name: 'D', slug: 'd', supabaseRef: 'elsewherecccccccccccc' },
  ] }))
  writeFileSync(config, JSON.stringify({ supabase: { apps: { a: { tablePrefixes: ['a_'] }, b: { buckets: ['b-media'] }, c: { tablePrefixes: ['c_'] } } } }))
  const realFetch = globalThis.fetch
  const realToken = process.env.SUPABASE_ACCESS_TOKEN
  process.env.SUPABASE_ACCESS_TOKEN = 'test-token'
  const ok = (body) => new Response(JSON.stringify(body), { status: 200 })
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith('/v1/projects')) return ok([{ id: 'sharedrefaaaaaaaaaaa', organization_slug: 'org1', status: 'ACTIVE_HEALTHY' }, { id: 'ownrefbbbbbbbbbbbbbb', organization_slug: 'org1', status: 'ACTIVE_HEALTHY' }])
    if (u.endsWith('/v1/organizations/org1')) return ok({ plan: 'pro' })
    if (u.includes('/billing/addons')) return ok({ selected_addons: [{ type: 'compute_instance', variant: { price: { amount: 10, interval: 'monthly' } } }] })
    if (u.includes('/database/query')) {
      const q = JSON.parse(init.body).query
      // Only the shared project is measured; a project one app has to itself is not.
      assert.ok(u.includes('sharedrefaaaaaaaaaaa'))
      return ok(q.includes('storage.objects') ? [{ bucket_id: 'b-media', bytes: 200 }] : [{ name: 'a_rows', bytes: 100 }, { name: 'other_product', bytes: 700 }])
    }
    return new Response('{}', { status: 404 })
  }
  try {
    const r = await run(parseArgs(['--org', id(9), '--config', config, '--sources', sources, '--only', 'supabase', '--dry-run']), { now: new Date('2026-01-31T00:00:00Z') })
    const by = Object.fromEntries(r.lines.map((l) => [`${l.projectId ?? 'team'}|${l.component}`, l]))
    // Pro $25 over 2 projects + compute $20 − $10 credit, half each → $17.50 per project.
    assert.equal(by[`${id(3)}|supabase.project`].monthlyUsd, 17.5)
    assert.equal(by[`${id(1)}|supabase.project`].monthlyUsd, 1.75)
    assert.equal(by[`${id(2)}|supabase.project`].monthlyUsd, 3.5)
    assert.equal(by['team|supabase.shared.sharedre'].monthlyUsd, 12.25)
    assert.equal(by[`${id(1)}|supabase.project`].share.fraction, 0.1)
    assert.ok(r.notes.some((n) => n.includes('(d)') && n.includes('cannot see')))
  } finally {
    globalThis.fetch = realFetch
    if (realToken === undefined) delete process.env.SUPABASE_ACCESS_TOKEN
    else process.env.SUPABASE_ACCESS_TOKEN = realToken
  }
})

test('a shared Supabase project is never split by the number of apps: prefixes from the card are used, and with none no app line is posted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-import-'))
  const sources = join(dir, 'sources.json')
  const config = join(dir, 'config.json')
  const id = (n) => `00000000-0000-4000-8000-00000000000${n}`
  const app = (n, slug, tablePrefixes) => ({ projectId: id(n), name: slug, slug, supabaseRef: 'sharedrefaaaaaaaaaaa', tablePrefixes })
  writeFileSync(config, JSON.stringify({}))
  const realFetch = globalThis.fetch
  const realToken = process.env.SUPABASE_ACCESS_TOKEN
  process.env.SUPABASE_ACCESS_TOKEN = 'test-token'
  const ok = (body) => new Response(JSON.stringify(body), { status: 200 })
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (u.endsWith('/v1/projects')) return ok([{ id: 'sharedrefaaaaaaaaaaa', organization_slug: 'org1', status: 'ACTIVE_HEALTHY' }])
    if (u.endsWith('/v1/organizations/org1')) return ok({ plan: 'pro' })
    if (u.includes('/billing/addons')) return ok({ selected_addons: [] })
    if (u.includes('/database/query')) return ok(JSON.parse(init.body).query.includes('storage.objects') ? [] : [{ name: 'x_rows', bytes: 300 }, { name: 'y_rows', bytes: 100 }, { name: 'ops', bytes: 600 }])
    return new Response('{}', { status: 404 })
  }
  const runWith = async (apps) => {
    writeFileSync(sources, JSON.stringify({ apps }))
    return run(parseArgs(['--org', id(9), '--config', config, '--sources', sources, '--only', 'supabase', '--dry-run']), { now: new Date('2026-01-31T00:00:00Z') })
  }
  try {
    // No prefixes anywhere: nothing to split by, so no app line (never $25 ÷ 2), and a note says how to fix it.
    const none = await runWith([app(1, 'x', []), app(2, 'y', [])])
    assert.deepEqual(none.lines.filter((l) => l.component === 'supabase.project'), [])
    assert.ok(none.notes.some((n) => n.includes('shared by x, y') && n.includes('break-even card')))
    // Prefixes set on the card (via /sources): split by bytes, 30% and 10%, the rest a team line.
    const card = await runWith([app(1, 'x', ['x_']), app(2, 'y', ['y_'])])
    const by = Object.fromEntries(card.lines.map((l) => [`${l.projectId ?? 'team'}|${l.component}`, l]))
    assert.equal(by[`${id(1)}|supabase.project`].share.fraction, 0.3)
    assert.equal(by[`${id(2)}|supabase.project`].share.fraction, 0.1)
    assert.match(by[`${id(1)}|supabase.project`].share.basis, /^measured: bytes/)
    assert.ok(by['team|supabase.shared.sharedre'])
  } finally {
    globalThis.fetch = realFetch
    if (realToken === undefined) delete process.env.SUPABASE_ACCESS_TOKEN
    else process.env.SUPABASE_ACCESS_TOKEN = realToken
  }
})
