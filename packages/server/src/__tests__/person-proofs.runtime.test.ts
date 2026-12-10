/**
 * Runs migration 20261216180000 on PGlite (R4-2, lead, on the owner's delegation, 2026-12-10):
 *   - claim_person_proof: one verification proves one decision (single use); the session's factor
 *     must be verified and of the amr's kind; a new factor counts only once confirmed from the email
 *     or 24 h after its alert (never on age alone); a passkey whose stored assertion says the user was
 *     not verified is refused; a stale time is refused;
 *   - record_fix_decision: person_verified needs a proof id and replaces an unverified console row;
 *   - record_hold_decision: "fine" needs a verified person; "needs a fix" may be unverified;
 *   - fix_outcome_baseline counts person_verified, never console_session;
 *   - the helm copy is byte-identical and the migration runs twice.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const MIGRATION = read('../../supabase/migrations/20261216180000_person_proofs.sql')
const HELM = read('../../../../deploy/helm/migrations/20261216180000_person_proofs.sql')
const HOLDS = read('../../supabase/migrations/20261216150000_fix_hold_person_decisions.sql')

const P = '10000000-0000-4000-8000-000000000001'
const A1 = '20000000-0000-4000-8000-000000000001'
const A2 = '20000000-0000-4000-8000-000000000002'
const A3 = '20000000-0000-4000-8000-000000000003'
const U = '30000000-0000-4000-8000-000000000001'
const OTHER = '30000000-0000-4000-8000-000000000002'
const S_OLD = '40000000-0000-4000-8000-000000000001' // factor alerted 2 days ago
const S_NEW = '40000000-0000-4000-8000-000000000002' // factor added now, not alerted
const S_TOTP = '40000000-0000-4000-8000-000000000003'
const S_NOFACTOR = '40000000-0000-4000-8000-000000000004'
const S_NOUV = '40000000-0000-4000-8000-000000000005'
const F_OLD = '50000000-0000-4000-8000-000000000001'
const F_NEW = '50000000-0000-4000-8000-000000000002'
const F_TOTP = '50000000-0000-4000-8000-000000000003'
const F_NOUV = '50000000-0000-4000-8000-000000000004'
const F_NODATA = '50000000-0000-4000-8000-000000000005'
const F_ODD = '50000000-0000-4000-8000-000000000006'
const S_NODATA = '40000000-0000-4000-8000-000000000006'
const S_ODD = '40000000-0000-4000-8000-000000000007'
const HASH = 'a'.repeat(64)
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create table auth.mfa_factors (id uuid primary key, user_id uuid not null, friendly_name text, factor_type text not null, status text not null,
      created_at timestamptz not null default now(), last_webauthn_challenge_data jsonb);
    create table auth.sessions (id uuid primary key, user_id uuid not null, factor_id uuid);
    insert into auth.users values ('${U}'), ('${OTHER}');
    insert into auth.mfa_factors values
      ('${F_OLD}', '${U}', 'Laptop', 'webauthn', 'verified', now() - interval '3 days', '{"challenge":{"id":"c1","verified_at":null},"type":"request","credential_response":{"id":"k1","rawId":"azE","type":"public-key","clientExtensionResults":{},"Response":{"CollectedClientData":{"type":"webauthn.get","challenge":"x","origin":"https://mushi.kensaur.us"},"AuthenticatorData":{"rpid":"cnA","flags":5,"sign_count":3,"att_data":{"aaguid":null},"ext_data":null},"Signature":"c2ln","UserHandle":"dQ"},"Raw":{"id":"k1","rawId":"azE","type":"public-key","response":{"clientDataJSON":"e30","authenticatorData":"AAA","signature":"c2ln"}}}}'),
      ('${F_NEW}', '${U}', 'New key', 'webauthn', 'verified', now(), '{"type":"request","credential_response":{"Response":{"AuthenticatorData":{"flags":5}}}}'),
      ('${F_TOTP}', '${U}', 'Phone', 'totp', 'verified', now() - interval '3 days', null),
      ('${F_NOUV}', '${U}', 'Bare key', 'webauthn', 'verified', now() - interval '3 days', '{"type":"request","credential_response":{"Response":{"AuthenticatorData":{"flags":1}}}}'),
      ('${F_NODATA}', '${U}', 'Unread key', 'webauthn', 'verified', now() - interval '3 days', null),
      ('${F_ODD}', '${U}', 'Odd key', 'webauthn', 'verified', now() - interval '3 days', '{"type":"request","credential_response":{"Response":{"AuthenticatorData":{"flags":"5"}}}}');
    insert into auth.sessions values ('${S_OLD}', '${U}', '${F_OLD}'), ('${S_NEW}', '${U}', '${F_NEW}'), ('${S_TOTP}', '${U}', '${F_TOTP}'),
      ('${S_NOFACTOR}', '${U}', null), ('${S_NOUV}', '${U}', '${F_NOUV}'), ('${S_NODATA}', '${U}', '${F_NODATA}'), ('${S_ODD}', '${U}', '${F_ODD}');

    create table public.projects (id uuid primary key);
    create table public.fix_attempts (id uuid primary key, project_id uuid not null references public.projects(id), commit_sha text, expectation jsonb);
    create table public.fix_decisions (
      id uuid primary key default gen_random_uuid(), project_id uuid not null, fix_attempt_id uuid not null unique, decision text not null,
      decided_by_kind text not null, actor_evidence text not null, decided_by_user uuid, decided_by_login text, decided_at timestamptz not null,
      head_sha text, pr_number integer, promised_bucket text, source text not null, updated_at timestamptz default now(),
      constraint fix_decisions_actor_evidence_check check (actor_evidence in ('console_session', 'console_automation', 'console_unverified', 'github_login', 'github_bot', 'mushi_app', 'fold_listing', 'none')));
    create table public.fix_attention_events (fix_attempt_id uuid, source text, actor_kind text, at timestamptz);
    create table public.reports (id uuid primary key);
    create table public.fix_merge_queue (id uuid primary key default gen_random_uuid(), fix_attempt_id uuid);
    create table public.breakdown_person_labels (id uuid primary key default gen_random_uuid(), report_id uuid, labeller_id uuid, code text);
    insert into public.projects values ('${P}');
    insert into public.fix_attempts values ('${A1}', '${P}', 'h1', null), ('${A2}', '${P}', 'h2', null), ('${A3}', '${P}', 'h3', null);
    insert into public.fix_decisions (project_id, fix_attempt_id, decision, decided_by_kind, actor_evidence, decided_at, source)
      values ('${P}', '${A3}', 'rejected', 'person', 'console_session', now(), 'console');
    -- F_OLD was alerted two days ago; F_TOTP was confirmed from the email.
  `)
  await db.exec(HOLDS)
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
  await db.exec(`
    insert into public.person_factor_trust (factor_id, user_id, factor_type, factor_created_at, alerted_at) values
      ('${F_OLD}', '${U}', 'webauthn', now() - interval '3 days', now() - interval '2 days'),
      ('${F_NOUV}', '${U}', 'webauthn', now() - interval '3 days', now() - interval '2 days'),
      ('${F_NODATA}', '${U}', 'webauthn', now() - interval '3 days', now() - interval '2 days'),
      ('${F_ODD}', '${U}', 'webauthn', now() - interval '3 days', now() - interval '2 days');
    insert into public.person_factor_trust (factor_id, user_id, factor_type, factor_created_at, alerted_at, confirmed_at) values
      ('${F_TOTP}', '${U}', 'totp', now() - interval '3 days', now() - interval '1 hour', now() - interval '30 minutes');
  `)
})
afterAll(async () => db.close())

type Claim = { ok: boolean; code?: string; proof_id?: string; user_verified?: boolean | null }
/** An amr time `secondsAgo` before now, as the API passes it (a fixed value, so a repeat is the same verification). */
const ago = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString()
const claim = async (session: string, method: string, at: string, user = U, items = '[]') =>
  (await db.query<{ r: Claim }>(`select public.claim_person_proof($1, $2, $3, $4::timestamptz, 'test', $5::jsonb) as r`, [user, session, method, at, items])).rows[0]!.r

describe('migration 20261216180000', () => {
  it('the helm copy is byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })

  it('a fresh passkey verification on an alerted, older factor is proof once, with user verification read', async () => {
    const at = ago(10)
    const first = await claim(S_OLD, 'mfa/webauthn', at, U, `["${A1}"]`)
    expect(first).toMatchObject({ ok: true, user_verified: true })
    expect(await claim(S_OLD, 'mfa/webauthn', at)).toEqual({ ok: false, code: 'proof_used' })
    const row = (await db.query<Record<string, unknown>>('select * from public.person_proofs where id = $1', [first.proof_id])).rows[0]!
    expect(row).toMatchObject({ user_id: U, session_id: S_OLD, factor_id: F_OLD, method: 'mfa/webauthn', purpose: 'test', items: [A1] })
  })

  it('refuses a stale time, a session with no factor, a factor of the other kind, and another user\'s session', async () => {
    expect(await claim(S_OLD, 'mfa/webauthn', ago(300))).toEqual({ ok: false, code: 'not_fresh' })
    expect(await claim(S_NOFACTOR, 'totp', ago(0))).toEqual({ ok: false, code: 'no_factor' })
    expect(await claim(S_OLD, 'totp', ago(0))).toEqual({ ok: false, code: 'no_factor' })
    expect(await claim(S_OLD, 'mfa/webauthn', ago(0), OTHER)).toEqual({ ok: false, code: 'no_factor' })
    expect(await claim(S_OLD, 'password', ago(0))).toEqual({ ok: false, code: 'no_factor' })
  })

  it('a new factor never counts on age alone: not until 24 h after its alert, or once confirmed from the email', async () => {
    expect(await claim(S_NEW, 'mfa/webauthn', ago(0))).toMatchObject({ ok: false, code: 'factor_new' })
    await db.query(`update auth.mfa_factors set created_at = now() - interval '5 days' where id = $1`, [F_NEW])
    // Old enough, but nobody was alerted: an agent could have enrolled it and waited.
    expect(await claim(S_NEW, 'mfa/webauthn', ago(1))).toMatchObject({ ok: false, code: 'factor_new' })
    const note = async (hash = HASH) => (await db.query<{ r: boolean }>('select public.note_person_factor_alert($1, $2, $3) as r', [U, F_NEW, hash])).rows[0]!.r
    const mark = async () => (await db.query<{ r: boolean }>('select public.mark_person_factor_alerted($1, $2) as r', [U, F_NEW])).rows[0]!.r
    // The email failed after the token was stored: the clock never started, so a day later it still does not count.
    expect(await note('c'.repeat(64))).toBe(true)
    await db.query(`update public.person_factor_trust set created_at = now() - interval '25 hours' where factor_id = $1`, [F_NEW])
    expect(await claim(S_NEW, 'mfa/webauthn', ago(4))).toMatchObject({ ok: false, code: 'factor_new' })
    // A retry replaces the token; the email goes out and the clock starts, once.
    expect(await note()).toBe(true)
    expect(await mark()).toBe(true)
    expect(await mark()).toBe(false)
    expect(await note()).toBe(false)
    expect(await claim(S_NEW, 'mfa/webauthn', ago(2))).toMatchObject({ ok: false, code: 'factor_new' })
    // The first, replaced token no longer confirms.
    expect((await db.query<{ r: string | null }>('select public.confirm_person_factor($1, $2) as r', [U, 'c'.repeat(64)])).rows[0]!.r).toBeNull()
    expect((await db.query<{ r: string | null }>('select public.confirm_person_factor($1, $2) as r', [OTHER, HASH])).rows[0]!.r).toBeNull()
    expect((await db.query<{ r: string | null }>('select public.confirm_person_factor($1, $2) as r', [U, 'b'.repeat(64)])).rows[0]!.r).toBeNull()
    expect((await db.query<{ r: string | null }>('select public.confirm_person_factor($1, $2) as r', [U, HASH])).rows[0]!.r).toBe(F_NEW)
    expect(await claim(S_NEW, 'mfa/webauthn', ago(3))).toMatchObject({ ok: true })
  })

  it('an alerted factor nobody confirmed counts 24 h after the email went out', async () => {
    const F = '50000000-0000-4000-8000-000000000009'
    const S = '40000000-0000-4000-8000-000000000009'
    await db.exec(`insert into auth.mfa_factors values ('${F}', '${U}', 'Key 9', 'webauthn', 'verified', now(), '{"type":"request","credential_response":{"Response":{"AuthenticatorData":{"flags":5}}}}'); insert into auth.sessions values ('${S}', '${U}', '${F}');`)
    expect((await db.query<{ r: boolean }>('select public.note_person_factor_alert($1, $2, $3) as r', [U, F, 'd'.repeat(64)])).rows[0]!.r).toBe(true)
    expect((await db.query<{ r: boolean }>('select public.mark_person_factor_alerted($1, $2) as r', [U, F])).rows[0]!.r).toBe(true)
    expect(await claim(S, 'mfa/webauthn', ago(5))).toMatchObject({ ok: false, code: 'factor_new' })
    await db.query(`update public.person_factor_trust set alerted_at = now() - interval '25 hours' where factor_id = $1`, [F])
    expect(await claim(S, 'mfa/webauthn', ago(6))).toMatchObject({ ok: true })
  })

  it('a confirmed authenticator app is proof; a passkey that did not verify the user is not', async () => {
    expect(await claim(S_TOTP, 'totp', ago(0))).toMatchObject({ ok: true, user_verified: null })
    expect(await claim(S_NOUV, 'mfa/webauthn', ago(0))).toEqual({ ok: false, code: 'no_user_verification' })
  })

  it('fails closed: a passkey whose user-verification flag cannot be read is not proof (lead, 2026-12-10)', async () => {
    expect(await claim(S_NODATA, 'mfa/webauthn', ago(0))).toEqual({ ok: false, code: 'no_user_verification' })
    expect(await claim(S_ODD, 'mfa/webauthn', ago(0))).toEqual({ ok: false, code: 'no_user_verification' })
    // Nothing was recorded for either.
    const n = (await db.query<{ n: number }>('select count(*)::int as n from public.person_proofs where factor_id in ($1, $2)', [F_NODATA, F_ODD])).rows[0]!.n
    expect(n).toBe(0)
  })

  it('a proved batch is spent one listed item at a time, once each, by the same person, for its purpose', async () => {
    const at = ago(7)
    const batch = (await db.query<{ r: Claim }>(`select public.claim_person_proof($1, $2, 'mfa/webauthn', $3::timestamptz, 'merge_batch', $4::jsonb) as r`, [U, S_OLD, at, JSON.stringify([A1, A2])])).rows[0]!.r
    expect(batch.ok).toBe(true)
    const use = async (item: string, user = U, purpose = 'merge_batch') =>
      (await db.query<{ r: Claim }>('select public.use_person_proof_item($1, $2, $3, $4) as r', [user, batch.proof_id, item, purpose])).rows[0]!.r
    expect(await use(A1)).toMatchObject({ ok: true })
    expect(await use(A1)).toEqual({ ok: false, code: 'proof_used' })
    expect(await use(A3)).toEqual({ ok: false, code: 'not_fresh' })
    expect(await use(A2, OTHER)).toEqual({ ok: false, code: 'not_fresh' })
    expect(await use(A2, U, 'merge')).toEqual({ ok: false, code: 'not_fresh' })
    await db.query(`update public.person_proofs set created_at = now() - interval '11 minutes' where id = $1`, [batch.proof_id])
    expect(await use(A2)).toEqual({ ok: false, code: 'not_fresh' })
  })

  it('person_factors lists each factor and whether it counts now', async () => {
    const list = (await db.query<{ r: Array<{ id: string; counts: boolean }> }>('select public.person_factors($1) as r', [U])).rows[0]!.r
    expect(Object.fromEntries(list.filter((f) => [F_OLD, F_NEW, F_TOTP, F_NOUV].includes(f.id)).map((f) => [f.id, f.counts]))).toEqual({ [F_OLD]: true, [F_NEW]: true, [F_TOTP]: true, [F_NOUV]: true })
  })

  it('record_fix_decision: person_verified needs a proof and replaces an unverified console decision', async () => {
    const proof = (await db.query<{ id: string }>('select id from public.person_proofs limit 1')).rows[0]!.id
    const rec = (args: unknown[]) => db.query<{ r: string }>('select public.record_fix_decision($1, $2, $3, $4, $5, now(), null, $6, null, false, $7) as r', args)
    await expect(rec([A1, 'rejected', 'person', 'person_verified', 'console', U, null])).rejects.toThrow(/needs a proof/)
    expect((await rec([A1, 'rejected', 'external', 'console_unverified', 'console', U, null])).rows[0]!.r).toBe('inserted')
    expect((await rec([A1, 'rejected', 'person', 'person_verified', 'console', U, proof])).rows[0]!.r).toBe('upgraded')
    expect((await db.query('select decided_by_kind, actor_evidence, person_proof_id from public.fix_decisions where fix_attempt_id = $1', [A1])).rows[0]).toEqual({ decided_by_kind: 'person', actor_evidence: 'person_verified', person_proof_id: proof })
    // The pre-proof console_session row stays as stored (no rewrite).
    expect((await db.query('select actor_evidence from public.fix_decisions where fix_attempt_id = $1', [A3])).rows[0]).toEqual({ actor_evidence: 'console_session' })
  })

  it('an agent account\'s decision is kind agent with agent_account, never mixed with a person', async () => {
    const rec = (args: unknown[]) => db.query<{ r: string }>('select public.record_fix_decision($1, $2, $3, $4, $5, now(), null, $6, null, false, null) as r', args)
    await expect(rec([A2, 'rejected', 'person', 'agent_account', 'console', U])).rejects.toThrow(/agent_account goes with kind agent/)
    await expect(rec([A2, 'rejected', 'agent', 'console_unverified', 'console', U])).rejects.toThrow(/agent_account goes with kind agent/)
    expect((await rec([A2, 'rejected', 'agent', 'agent_account', 'console', U])).rows[0]!.r).toBe('inserted')
    const hold = (args: unknown[]) => db.query<{ r: string }>('select public.record_hold_decision($1, $2, $3, $4, $5, $6) as r', args)
    await expect(hold([A3, 'fine', U, null, 'agent_account', null])).rejects.toThrow(/verified person/)
    expect((await hold([A3, 'needs_fix', U, 'agent note', 'agent_account', null])).rows[0]!.r).toBe('inserted')
    await db.query(`insert into public.breakdown_person_labels (report_id, labeller_id, code, evidence) values (gen_random_uuid(), $1, 'ack', 'agent_account')`, [U])
    await db.query('delete from public.fix_decisions where fix_attempt_id = $1', [A2])
    await db.query('delete from public.fix_hold_decisions where fix_attempt_id = $1', [A3])
    await db.query(`delete from public.breakdown_person_labels where evidence = 'agent_account'`)
  })

  it('fix_outcome_baseline counts a verified person, never a console_session', async () => {
    const rows = (await db.query<{ actor_evidence: string; person_counted: number }>('select actor_evidence, person_counted from public.fix_outcome_baseline order by 1')).rows
    expect(rows).toEqual([{ actor_evidence: 'console_session', person_counted: 0 }, { actor_evidence: 'person_verified', person_counted: 1 }])
  })

  it('record_hold_decision: "fine" needs a verified person; "needs a fix" may be unverified', async () => {
    const proof = (await db.query<{ id: string }>('select id from public.person_proofs limit 1')).rows[0]!.id
    const hold = (args: unknown[]) => db.query<{ r: string }>('select public.record_hold_decision($1, $2, $3, $4, $5, $6) as r', args)
    await expect(hold([A2, 'fine', U, null, 'console_unverified', null])).rejects.toThrow(/verified person/)
    await expect(hold([A2, 'fine', U, null, 'console_session', null])).rejects.toThrow(/evidence must be/)
    await expect(hold([A2, 'fine', U, null, 'person_verified', null])).rejects.toThrow(/needs a proof/)
    expect((await hold([A2, 'needs_fix', U, 'Loops on Safari.', 'console_unverified', null])).rows[0]!.r).toBe('inserted')
    expect((await hold([A2, 'fine', U, null, 'person_verified', proof])).rows[0]!.r).toBe('updated')
    expect((await db.query('select outcome, evidence, proof_id from public.fix_hold_decisions where fix_attempt_id = $1', [A2])).rows[0]).toEqual({ outcome: 'fine', evidence: 'person_verified', proof_id: proof })
  })

  it('blind labels default to unverified; Judge reviews have an evidence column', async () => {
    await db.query(`insert into public.breakdown_person_labels (report_id, labeller_id, code) values (gen_random_uuid(), $1, 'ack')`, [U])
    expect((await db.query('select evidence from public.breakdown_person_labels')).rows[0]).toEqual({ evidence: 'console_unverified' })
    const cols = (await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'reports' and column_name = 'category_confirmed_evidence'`)).rows
    expect(cols).toHaveLength(1)
  })

  it('every new table and function is service-role only', async () => {
    const T = "('person_proofs', 'person_factor_trust', 'person_proof_uses', 'fix_verified_reads', 'person_security_settings')"
    const grants = (await db.query<{ grantee: string; table_name: string }>(`select grantee, table_name from information_schema.role_table_grants where table_name in ${T} and grantee in ('anon', 'authenticated')`)).rows
    expect(grants).toEqual([])
    const rls = (await db.query<{ relname: string; relrowsecurity: boolean }>(`select relname, relrowsecurity from pg_class where relname in ${T} order by 1`)).rows
    expect(rls.map((r) => [r.relname, r.relrowsecurity])).toEqual([
      ['fix_verified_reads', true], ['person_factor_trust', true], ['person_proof_uses', true], ['person_proofs', true], ['person_security_settings', true],
    ])
  })

  it('a verified read is pinned to a head and a proof; queued_proof_id and the sign-in setting exist', async () => {
    const proof = (await db.query<{ id: string }>('select id from public.person_proofs limit 1')).rows[0]!.id
    const ins = (head: string, via = 'hold_fine') => db.query('insert into public.fix_verified_reads (fix_attempt_id, project_id, head_sha, proof_id, user_id, via) values ($1, $2, $3, $4, $5, $6)', [A1, P, head, proof, U, via])
    await ins('h1abcdef')
    await expect(ins('h1abcdef')).rejects.toThrow()
    await expect(ins('h2abcdef', 'console_view')).rejects.toThrow()
    await expect(ins('')).rejects.toThrow()
    const cols = (await db.query<{ table_name: string; column_name: string }>(`select table_name, column_name from information_schema.columns where (table_name = 'fix_merge_queue' and column_name = 'queued_proof_id') or (table_name = 'person_security_settings' and column_name = 'require_mfa_at_sign_in')`)).rows
    expect(cols).toHaveLength(2)
    await db.query('insert into public.person_security_settings (user_id) values ($1)', [U])
    expect((await db.query('select require_mfa_at_sign_in from public.person_security_settings where user_id = $1', [U])).rows[0]).toEqual({ require_mfa_at_sign_in: false })
  })
})
