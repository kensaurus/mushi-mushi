/**
 * The gift-card yearly cap and the identity-check threshold are enforced in
 * the database, under the tester's lock (migration 20261216230000, security
 * pass 2026-12-14). The route read the year's total and then inserted, with
 * no lock between, so two redemptions at once could both pass the cap.
 * Runs on real Postgres (PGlite).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { KYC_ANNUAL_CAP_USD, KYC_THRESHOLD_USD } from '../../supabase/functions/_shared/tester-marketplace-helpers.ts'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const SQL = readFileSync(resolve(MIGRATIONS, '20261216230000_tester_gift_card_limits_under_lock.sql'), 'utf8')
const AWARD_SQL = readFileSync(resolve(MIGRATIONS, '20261212300100_bounty_award_limits.sql'), 'utf8')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T1 = id(1), T2 = id(2)

let db: PGlite
let n = 0
const redeem = async (tester: string, faceValueUsd: number, opts: { kind?: string; status?: string; requestedAt?: string } = {}) => {
  n++
  await db.query(
    `insert into public.tester_redemptions (tester_id, kind, points_spent, face_value_usd, status, idempotency_key, requested_at)
     values ($1, $2, 100, $3, $4, $5, coalesce($6::timestamptz, now()))`,
    [tester, opts.kind ?? 'gift_card', faceValueUsd, opts.status ?? 'pending', `k${n}`, opts.requestedAt ?? null],
  )
}
const refused = async (p: Promise<unknown>) => {
  try {
    await p
    return null
  } catch (err) {
    return (err as { code?: string; message?: string })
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
  await db.exec(SQL)
}, 60_000)
afterAll(() => db.close())

describe('gift card limits in the database', () => {
  it('refuses a gift card that would pass the yearly cap', async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    await redeem(T1, KYC_ANNUAL_CAP_USD - 10)
    const err = await refused(redeem(T1, 11))
    expect(err).toMatchObject({ code: '23514' })
    expect(err?.message).toContain('gift_card_annual_cap_exceeded')
    expect(await refused(redeem(T1, 10))).toBeNull()
  })

  it('counts pending, processing and complete gift cards of this UTC year only', async () => {
    await db.query(`insert into public.tester_kyc values ($1, 'cleared')`, [T1])
    await redeem(T1, 300, { status: 'complete' })
    await redeem(T1, 200, { status: 'withheld' })
    await redeem(T1, 200, { status: 'failed' })
    await redeem(T1, 500, { requestedAt: `${new Date().getUTCFullYear() - 1}-12-31T12:00:00Z` })
    await redeem(T1, 500, { kind: 'mushi_pro_credit' })
    expect(await refused(redeem(T1, KYC_ANNUAL_CAP_USD - 300))).toBeNull()
    expect((await refused(redeem(T1, 1)))?.message).toContain('gift_card_annual_cap_exceeded')
  })

  it('needs a cleared identity check once the year reaches the threshold', async () => {
    await redeem(T2, KYC_THRESHOLD_USD - 50)
    expect((await refused(redeem(T2, 50)))?.message).toContain('gift_card_kyc_required')
    await db.query(`insert into public.tester_kyc values ($1, 'review')`, [T2])
    expect((await refused(redeem(T2, 50)))?.message).toContain('gift_card_kyc_required')
    await db.query(`update public.tester_kyc set withholding_status = 'cleared' where tester_id = $1`, [T2])
    expect(await refused(redeem(T2, 50))).toBeNull()
  })

  it('leaves other kinds alone', async () => {
    expect(await refused(redeem(T1, 5000, { kind: 'mushi_pro_credit' }))).toBeNull()
  })

  it('uses the same numbers as the route and the same lock as award_tester_points', () => {
    expect(SQL).toMatch(new RegExp(`c_annual_cap_usd\\s+constant numeric := ${KYC_ANNUAL_CAP_USD};`))
    expect(SQL).toMatch(new RegExp(`c_kyc_threshold_usd\\s+constant numeric := ${KYC_THRESHOLD_USD};`))
    const lock = "pg_advisory_xact_lock(hashtextextended('bounty-tester:' || "
    expect(AWARD_SQL).toContain(`${lock}p_tester_id::text, 0))`)
    expect(SQL).toContain(`${lock}new.tester_id::text, 0))`)
  })
})
