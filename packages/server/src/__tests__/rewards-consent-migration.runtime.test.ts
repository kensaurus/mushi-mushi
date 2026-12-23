/**
 * The rewards consent columns (20261223120400) on a real Postgres: added
 * twice without harm, nothing filled in for people who are already there, and
 * only the two known ways of asking are taken.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { rewardsAnswer } from '../../supabase/functions/_shared/rewards-consent.ts'

const SQL = readFileSync(resolve(__dirname, '../../supabase/migrations/20261223120400_rewards_consent_proof.sql'), 'utf8')
let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`create table public.end_users (id int primary key, opted_in_to_rewards boolean not null default false);
    insert into public.end_users values (1, true), (2, false);`)
  await db.exec(SQL)
  await db.exec(SQL)
}, 60_000)
afterAll(() => db.close())

it('people from before it are asked again: no answer is made up for them', async () => {
  const { rows } = await db.query<Record<string, never>>('select * from public.end_users order by id')
  expect(rows.map((r) => r.opted_in_to_rewards)).toEqual([true, false])
  expect(rows.map(rewardsAnswer)).toEqual(['unasked', 'unasked'])
})

it('takes an answer with its proof and refuses an unknown way of asking', async () => {
  const answer = (how: string) =>
    db.query(`update public.end_users set rewards_consent_at = now(), rewards_consent_text = 't1', rewards_consent_how = $1 where id = 1`, [how])
  await answer('question')
  const { rows } = await db.query<Record<string, never>>('select * from public.end_users where id = 1')
  expect(rewardsAnswer(rows[0])).toBe('yes')
  await expect(answer('auto')).rejects.toThrow(/rewards_consent_how/)
})
