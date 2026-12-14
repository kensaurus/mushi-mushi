/**
 * Releasing a withheld gift card (POST /v1/admin/tester-redemptions/:id/approve
 * flips it withheld -> pending with an UPDATE) is held to the same yearly cap
 * and identity-check threshold as a new one (migration 20261216233500,
 * completion review 2026-12-14). Before it, the trigger ran BEFORE INSERT only,
 * so the release skipped both limits. Runs on real Postgres (PGlite), with the
 * migrations applied in order.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { KYC_ANNUAL_CAP_USD, KYC_THRESHOLD_USD } from '../../supabase/functions/_shared/tester-marketplace-helpers.ts'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const INSERT_ONLY = readFileSync(resolve(MIGRATIONS, '20261216230000_tester_gift_card_limits_under_lock.sql'), 'utf8')
const ON_RELEASE = readFileSync(resolve(MIGRATIONS, '20261216233500_tester_gift_card_limits_on_release.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T1 = id(1)

let db: PGlite
let n = 0
/** Insert a redemption; answers its id. */
const redeem = async (tester: string, faceValueUsd: number, opts: { kind?: string; status?: string } = {}): Promise<string> => {
  n++
  const r = await db.query<{ id: string }>(
    `insert into public.tester_redemptions (tester_id, kind, points_spent, face_value_usd, status, idempotency_key)
     values ($1, $2, 100, $3, $4, $5) returning id`,
    [tester, opts.kind ?? 'gift_card', faceValueUsd, opts.status ?? 'pending', `k${n}`],
  )
  return r.rows[0]!.id
}
/** The approve route's write: withheld -> pending. */
const release = (redemptionId: string, to = 'pending') =>
  db.query(`update public.tester_redemptions set status = $2 where id = $1 and status = 'withheld'`, [redemptionId, to])
const setStatus = (redemptionId: string, to: string) => db.query(`update public.tester_redemptions set status = $2 where id = $1`, [redemptionId, to])
const refused = async (p: Promise<unknown>) => {
  try {
    await p
    return null
  } catch (err) {
    return err as { code?: string; message?: string }
  }
}

beforeEach(async () => {
  await db?.close()
  db = new PGlite()
  await db.exec(`
    create schema private;
    create table public.tester_redemptions (
      id uuid primary key default gen_random_uuid(),
      tester_id uuid not null,
      kind text not null,
      points_spent int not null,
      face_value_usd numeric,
      status text not null default 'pending',
      idempotency_key text unique not null,
      requested_at timestamptz not null default now()
    );
    create table public.tester_kyc (tester_id uuid primary key, withholding_status text not null default 'pending');
  `)
  await db.exec(INSERT_ONLY)
  await db.exec(ON_RELEASE)
}, 60_000)
afterAll(() => db.close())

describe('releasing a withheld gift card checks the limits again', () => {
  it('refuses a release that would pass the yearly cap, and the row stays withheld', async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    await redeem(T1, KYC_ANNUAL_CAP_USD - 10)
    const held = await redeem(T1, 50, { status: 'withheld' })
    const err = await refused(release(held))
    expect(err).toMatchObject({ code: '23514' })
    expect(err?.message).toContain('gift_card_annual_cap_exceeded')
    const row = await db.query<{ status: string }>(`select status from public.tester_redemptions where id = $1`, [held])
    expect(row.rows[0]!.status).toBe('withheld')
  })

  it('refuses a release over the identity threshold without a cleared check', async () => {
    await redeem(T1, KYC_THRESHOLD_USD - 50)
    const held = await redeem(T1, 50, { status: 'withheld' })
    expect((await refused(release(held)))?.message).toContain('gift_card_kyc_required')
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    expect(await refused(release(held))).toBeNull()
  })

  it('a release under both limits goes through, and the row is not counted twice', async () => {
    // Alone, the row is the whole year: counting it in the sum as well would double it past the threshold.
    const held = await redeem(T1, KYC_THRESHOLD_USD - 1, { status: 'withheld' })
    expect(await refused(release(held))).toBeNull()
  })

  it('a failed gift card sent again (failed -> pending) is checked too', async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    await redeem(T1, KYC_ANNUAL_CAP_USD - 10)
    const failed = await redeem(T1, 50, { status: 'failed' })
    expect((await refused(setStatus(failed, 'pending')))?.message).toContain('gift_card_annual_cap_exceeded')
  })

  it('moves inside the counted set (pending -> processing -> complete) are not checked again', async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    const a = await redeem(T1, KYC_ANNUAL_CAP_USD)
    expect(await refused(setStatus(a, 'processing'))).toBeNull()
    expect(await refused(setStatus(a, 'complete'))).toBeNull()
  })

  it("the worker's claim (pending -> sending -> complete) is inside the counted set: never refused after the card was sent", async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    const a = await redeem(T1, KYC_ANNUAL_CAP_USD)
    expect(await refused(setStatus(a, 'sending'))).toBeNull()
    expect(await refused(setStatus(a, 'complete'))).toBeNull()
  })

  it('an order in flight (sending) counts toward the cap for the next release', async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    const a = await redeem(T1, KYC_ANNUAL_CAP_USD - 10)
    await setStatus(a, 'sending')
    const failed = await redeem(T1, 50, { status: 'failed' })
    expect((await refused(setStatus(failed, 'pending')))?.message).toContain('gift_card_annual_cap_exceeded')
  })

  it('leaves other kinds alone', async () => {
    const held = await redeem(T1, 5000, { kind: 'mushi_pro_credit', status: 'withheld' })
    expect(await refused(release(held, 'complete'))).toBeNull()
  })

  it('keeps the numbers and the lock of the insert check', () => {
    expect(ON_RELEASE).toMatch(new RegExp(`c_annual_cap_usd\\s+constant numeric := ${KYC_ANNUAL_CAP_USD};`))
    expect(ON_RELEASE).toMatch(new RegExp(`c_kyc_threshold_usd\\s+constant numeric := ${KYC_THRESHOLD_USD};`))
    expect(ON_RELEASE).toContain("pg_advisory_xact_lock(hashtextextended('bounty-tester:' || new.tester_id::text, 0))")
    expect(ON_RELEASE).toMatch(/before insert or update of status on public\.tester_redemptions/)
  })
})
