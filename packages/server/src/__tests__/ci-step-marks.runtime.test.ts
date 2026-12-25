/**
 * The marks of the ci-sync steps (ADR 0157) on real Postgres (PGlite), migration 20261224210000:
 * one holder at a time, a cut is counted and an orderly end is not, parts are kept, and what a
 * person asks for while a check runs is done afterwards.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261224210000_ci_step_marks.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CHECK = id(1)
const KEY = `pr-check:${CHECK}`

let db: PGlite
type Claim = { claimed: boolean; cuts: number; taken_over: boolean; again: boolean; payload: Record<string, unknown> | null }
const claim = async (key: string, run: number, o: { step?: boolean; force?: boolean; check?: string } = {}) =>
  (await db.query<Claim>('select * from public.claim_ci_step($1, $2, 480, $3, $4, $5)', [key, id(run), o.step ?? true, o.force ?? false, o.check ?? null])).rows[0]!
const end = async (key: string, run: number, payload: unknown = null) =>
  (await db.query<{ r: string }>('select public.end_ci_step($1, $2, $3::jsonb) as r', [key, id(run), payload === null ? null : JSON.stringify(payload)])).rows[0]!.r
const cut = async (run: number) => (await db.query<{ r: number }>('select public.cut_ci_step($1) as r', [id(run)])).rows[0]!.r
const marks = async () => (await db.query<{ key: string; cuts: number; again: boolean; run: string | null }>('select key, cuts, again, run from public.ci_step_marks order by key')).rows
const expire = () => db.exec("update public.ci_step_marks set lease_until = now() - interval '1 second' where lease_until is not null")

beforeAll(async () => {
  db = new PGlite()
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin; create table public.pr_checks (id uuid primary key);')
  await db.exec('create function public.require_second_step(regclass) returns void language sql as $$ select $$;')
  await db.exec(`begin; ${SQL} commit;`)
  await db.exec(`begin; ${SQL} commit;`)
}, 60_000)
beforeEach(() => db.exec(`delete from public.ci_step_marks; delete from public.pr_checks; insert into public.pr_checks values ('${CHECK}')`))
afterAll(() => db.close())

describe('claim_ci_step', () => {
  it('gives a key to one holder; the second is told it is held and changes nothing', async () => {
    expect(await claim('attempts', 11)).toEqual({ claimed: true, cuts: 0, taken_over: false, again: false, payload: null })
    expect(await claim('attempts', 12)).toMatchObject({ claimed: false })
    expect(await claim('ships', 13)).toMatchObject({ claimed: true })
    expect((await marks()).find((m) => m.key === 'attempts')!.run).toBe(id(11))
  })

  it('counts a step that never ended as a cut, and forgets the count at the next orderly end', async () => {
    await claim('attempts', 11)
    await expire()
    expect(await claim('attempts', 12)).toMatchObject({ claimed: true, cuts: 1, taken_over: true })
    await expire()
    expect(await claim('attempts', 13)).toMatchObject({ cuts: 2 })
    expect(await end('attempts', 13)).toBe('ended')
    expect(await claim('attempts', 14)).toMatchObject({ cuts: 0, taken_over: false })
  })

  it('does not count a webhook or console worker that was cut, but says the key was taken over', async () => {
    await claim(KEY, 11, { step: false, check: CHECK })
    await expire()
    expect(await claim(KEY, 12, { check: CHECK })).toMatchObject({ claimed: true, cuts: 0, taken_over: true })
  })
})

describe('end_ci_step', () => {
  it('keeps the parts of a check for the next step, and drops the row at the end', async () => {
    await claim(KEY, 11, { check: CHECK })
    expect(await end(KEY, 11, { folded: [1] })).toBe('ended')
    expect(await claim(KEY, 12, { check: CHECK })).toMatchObject({ cuts: 0, taken_over: false, payload: { folded: [1] } })
    // Cut in the second part: the first part is not done again.
    await expire()
    expect(await claim(KEY, 13, { check: CHECK })).toMatchObject({ cuts: 1, payload: { folded: [1] } })
    expect(await end(KEY, 13)).toBe('ended')
    expect(await marks()).toEqual([])
  })

  it('refuses a worker that no longer holds the key', async () => {
    await claim('attempts', 11)
    await expire()
    await claim('attempts', 12)
    expect(await end('attempts', 11)).toBe('lost')
    expect((await marks())[0]!.run).toBe(id(12))
  })

  it('keeps the row of a kind of step and of the pass, with what the next pass starts with', async () => {
    await claim('pass', 11, { step: false })
    await end('pass', 11, { next: 'ships' })
    expect(await claim('pass', 12, { step: false })).toMatchObject({ payload: { next: 'ships' } })
  })
})

describe('asked for again', () => {
  it('on a held check it is noted, the parts are thrown away, and the key is left to be done again', async () => {
    await claim(KEY, 11, { check: CHECK })
    expect(await claim(KEY, 12, { check: CHECK, step: false, force: true })).toMatchObject({ claimed: false })
    expect(await end(KEY, 11, { folded: ['read before the decision'] })).toBe('again')
    expect(await marks()).toEqual([{ key: KEY, cuts: 0, again: true, run: null }])
    expect(await claim(KEY, 13, { check: CHECK })).toMatchObject({ claimed: true, again: true, payload: null })
    expect(await end(KEY, 13)).toBe('ended')
    expect(await marks()).toEqual([])
  })

  it('on a check that was cut twice it starts from nothing', async () => {
    await claim(KEY, 11, { check: CHECK })
    await end(KEY, 11, { folded: [1] })
    for (const run of [12, 13]) { await claim(KEY, run, { check: CHECK }); await expire() }
    expect(await claim(KEY, 14, { check: CHECK, step: false, force: true })).toMatchObject({ claimed: true, cuts: 0, payload: null })
  })
})

describe('cut_ci_step', () => {
  it('ends only the lease of that call, so the next claim counts it at once', async () => {
    await claim('attempts', 11)
    await claim('ships', 12)
    expect(await cut(11)).toBe(1)
    expect(await cut(11)).toBe(0)
    expect(await claim('attempts', 13)).toMatchObject({ claimed: true, cuts: 1 })
    expect(await claim('ships', 14)).toMatchObject({ claimed: false })
    // The answer about the first call comes late: the new holder keeps its lease.
    expect(await cut(11)).toBe(0)
    expect(await claim('attempts', 15)).toMatchObject({ claimed: false })
  })
})

describe('who may use it', () => {
  it('only the service role reads the marks or calls the functions; a check takes its mark along', async () => {
    for (const role of ['anon', 'authenticated']) {
      for (const sql of ['select * from public.ci_step_marks', `select * from public.claim_ci_step('attempts', '${id(9)}', 480, true)`, `select public.end_ci_step('attempts', '${id(9)}')`, `select public.cut_ci_step('${id(9)}')`]) {
        await db.exec(`set role ${role}`)
        await expect(db.query(sql), `${role}: ${sql}`).rejects.toThrow(/permission denied/)
        await db.exec('reset role')
      }
    }
    await claim(KEY, 11, { check: CHECK })
    await db.exec('delete from public.pr_checks')
    expect(await marks()).toEqual([])
  })
})
