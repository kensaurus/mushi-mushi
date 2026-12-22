/**
 * FILE: upload-review-close-claim.runtime.test.ts
 * PURPOSE: The close claim filters ux_runs.updated_at in the query. Postgres
 *          timestamptz treats a value written as …Z and one read back as
 *          …+00:00 as the same instant. A string compare of those two forms
 *          does not. No schema change: this only checks the claim predicate.
 */
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const RUN = '00000000-0000-4000-8000-000000000001'

let db: PGlite

describe('upload review close claim on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      set time zone 'UTC';
      create table public.ux_runs (
        id uuid primary key,
        status text not null,
        updated_at timestamptz not null,
        current_progress jsonb
      );
      insert into public.ux_runs (id, status, updated_at, current_progress)
      values (
        '${RUN}',
        'running',
        '2026-12-13T10:00:00Z',
        '{"kind":"upload_review","finalizing":{"status":"done"}}'::jsonb
      );
    `)
  })

  afterAll(async () => {
    await db.close()
  })

  it('matches the claim when the stored instant is written as Z and asked for as Z', async () => {
    const r = await db.query<{ id: string }>(
      `select id from public.ux_runs
       where id = $1 and updated_at = $2::timestamptz and status = 'running'`,
      [RUN, '2026-12-13T10:00:00.000Z'],
    )
    expect(r.rows).toHaveLength(1)
  })

  it('matches the claim when the stored text form uses an offset', async () => {
    const stored = await db.query<{ text: string }>(`select updated_at::text as text from public.ux_runs where id = $1`, [RUN])
    expect(stored.rows[0]!.text).toBe('2026-12-13 10:00:00+00')
    expect(stored.rows[0]!.text).not.toBe('2026-12-13T10:00:00.000Z')
    const r = await db.query<{ id: string }>(
      `select id from public.ux_runs
       where id = $1 and updated_at = $2::timestamptz and status = 'running'`,
      [RUN, '2026-12-13T10:00:00+00:00'],
    )
    expect(r.rows).toHaveLength(1)
  })

  it('does not match a later version', async () => {
    const r = await db.query<{ id: string }>(
      `select id from public.ux_runs
       where id = $1 and updated_at = $2::timestamptz and status = 'running'`,
      [RUN, '2026-12-13T10:00:01.000Z'],
    )
    expect(r.rows).toHaveLength(0)
  })
})
