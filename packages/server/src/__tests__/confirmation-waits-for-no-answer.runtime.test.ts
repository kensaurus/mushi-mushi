/**
 * A reporter who only confirms a fix is not "waiting for a reply" (migration 20270101144000, on real Postgres).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20270101144000_a_confirmation_waits_for_no_answer.sql'), 'utf8')
let db: PGlite

/** One bug, the reporter's comments in order, then: is an answer owed, and was the last one recorded? */
async function after(comments: string[], seen: string | null = null) {
  const { rows } = await db.query<{ id: string }>('insert into public.reports (admin_seen_at) values ($1) returning id', [seen])
  const id = rows[0]!.id
  for (const body of comments) await db.query(`insert into public.report_comments (report_id, author_kind, body) values ($1, 'reporter', $2)`, [id, body])
  return (await db.query('select last_reporter_reply_at is not null as replied, last_reporter_reply_at > coalesce(admin_seen_at, $2) as waiting from public.reports where id = $1', [id, '1970-01-01'])).rows[0]
}

describe('who waits for an answer', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`create role anon; create role authenticated;
      create table public.reports (id uuid primary key default gen_random_uuid(), project_id uuid, reporter_token_hash text, admin_seen_at timestamptz, last_admin_reply_at timestamptz, last_reporter_reply_at timestamptz, awaiting_reporter_at timestamptz);
      create table public.report_comments (id bigserial primary key, report_id uuid, author_kind text, body text, visible_to_reporter boolean default true);`)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    await db.exec('create trigger fanout after insert on public.report_comments for each row execute function public.report_comments_fanout_to_reporter()')
  }, 60_000)
  afterAll(async () => {
    await db?.close()
  })

  it('nobody, after one press on "It works"', async () => {
    expect(await after(['[confirms]'])).toEqual({ replied: true, waiting: false })
    expect(await after(['[confirms]'], '2026-12-01')).toEqual({ replied: true, waiting: false })
  })

  it('a reporter who wrote words, or says it is not fixed', async () => {
    expect(await after(['It works, but the button is gone.'])).toEqual({ replied: true, waiting: true })
    expect(await after(['[not_fixed]'])).toEqual({ replied: true, waiting: true })
  })

  it('a question nobody read stays unread when "It works" follows', async () => {
    expect(await after(['Where is my photo?', '[confirms]'])).toEqual({ replied: true, waiting: true })
  })
})
