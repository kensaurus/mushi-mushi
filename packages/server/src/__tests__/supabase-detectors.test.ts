/**
 * `_shared/radar/supabase-detectors.ts` — Supabase security and storage hole
 * checks (Plan 020 Phase 2). Every rule: a hole, no hole, and unknown when
 * the input could not be read. The SQL constants are read-only SELECTs.
 */
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { ownBuckets } from '../../supabase/functions/_shared/connectors/own-buckets.ts'
import { describe, expect, it } from 'vitest'
import {
  evaluateBackups,
  evaluateGrantDivergence,
  evaluateOrphanedStorage,
  evaluateSecretRpcs,
  evaluateUnauthenticatedPaidFunctions,
  SQL_FUNCTION_GRANTS,
  SQL_SECRET_RPCS,
  SQL_STORAGE_SIZES,
  type FunctionGrantRow,
  type SecretRpcRow,
} from '../../supabase/functions/_shared/radar/supabase-detectors.ts'
import { supabaseRadarResults } from '../../supabase/functions/_shared/connectors/supabase.ts'

const GB = 1024 ** 3

describe('SQL constants', () => {
  it('are single read-only SELECT statements', () => {
    for (const sql of [SQL_SECRET_RPCS, SQL_STORAGE_SIZES, SQL_FUNCTION_GRANTS]) {
      expect(sql.trimStart().toLowerCase().startsWith('select')).toBe(true)
      expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|grant|revoke|truncate|create)\b/i)
      expect(sql).not.toContain(';')
    }
  })
})

describe('rpc_secret_reachable_by_anon', () => {
  const row = (over: Partial<SecretRpcRow>): SecretRpcRow => ({ schema: 'public', name: 'get_byok_key', args: 'p_project uuid', security_definer: true, anon_execute: false, public_execute: false, reads_secrets: true, ...over })

  it('flags a secret-reading definer function anyone can call, with a migration-file fix', () => {
    const r = evaluateSecretRpcs([row({ public_execute: true, reads_vault: true, checks_caller: false }), row({ name: 'safe_one' })])
    expect(r.state).toBe('finding')
    expect(r.findings).toHaveLength(1)
    expect(r.findings[0].severity).toBe('error')
    expect(r.findings[0].fix).toContain('revoke execute on function public.get_byok_key(p_project uuid) from anon, public;')
    expect(r.findings[0].fix).toMatch(/migration file/i)
  })

  it('is ok when none is reachable, and unknown when not read', () => {
    expect(evaluateSecretRpcs([row({}), row({ anon_execute: true, reads_secrets: false })]).state).toBe('ok')
    expect(evaluateSecretRpcs(null).state).toBe('unknown')
  })

  it('puts the matched secret terms in the evidence', () => {
    const r = evaluateSecretRpcs([row({ anon_execute: true, secret_terms: 'vault.decrypted_secrets' })])
    expect(r.findings[0].evidence).toMatchObject({ anonExecute: true, secretTerms: 'vault.decrypted_secrets' })
  })

  // 2026-12-16: a bare "key" flagged six public functions (a `key` config
  // column, `*_key` lookup columns, the word in a comment) as secret readers.
  it('counts secret-like names, not every word containing "key"', () => {
    // The term pattern exactly as the SQL sends it (Postgres word edges \m and \M become JS \b).
    const terms = /\\m(\[a-z_\]\*\(secret\|[^)]*\)\[a-z_\]\*)\\M'\)/.exec(SQL_SECRET_RPCS)?.[1]
    expect(terms).toBeTruthy()
    const term = new RegExp(`\\b${terms}\\b`, 'i')
    for (const hit of ['vault_secret_id', 'twm_webhook_secret', 'api_key', 'project_api_keys', 'apikey', 'private_key', 'signing_key', 'service_role_key', 'refresh_token', 'byok_keys', 'password_hash', 'oauth_credentials']) {
      expect(term.test(hit), hit).toBe(true)
    }
    for (const miss of ['key', 'noun_key', 'classifier_key', 'distractor_keys', 'glot_pos_category_key', 'component_key', 'keyword', 'monkey', 'idempotency_key']) {
      expect(term.test(miss), miss).toBe(false)
    }
  })

  it('strips SQL comments before matching and skips trigger functions', () => {
    expect(SQL_SECRET_RPCS).toContain("regexp_replace(regexp_replace(p.prosrc, '/\\*.*?\\*/', ' ', 'g'), '--[^\\n]*', ' ', 'g')")
    expect(SQL_SECRET_RPCS).toContain("p.prorettype <> 'trigger'::regtype")
    expect(SQL_SECRET_RPCS).not.toMatch(/\(secret\|key\)/)
  })
})

describe('storage_orphaned_bytes', () => {
  it('flags a large billed gap with an estimated cost', () => {
    const r = evaluateOrphanedStorage({ billedBytes: 2700 * GB, buckets: [{ bucket_id: 'photos', objects: 10, bytes: 40 * GB }] })
    expect(r.state).toBe('finding')
    expect(r.findings[0].message).toMatch(/estimate/i)
    expect(r.findings[0].fix).toMatch(/Storage API/)
    expect(r.findings[0].fix).toMatch(/Never delete storage rows with SQL/)
    expect((r.findings[0].evidence as { estimatedUsdPerMonth: number }).estimatedUsdPerMonth).toBeCloseTo(55.86, 1)
  })

  it('is ok under both thresholds, and unknown when either side is missing', () => {
    expect(evaluateOrphanedStorage({ billedBytes: 10.5 * GB, buckets: [{ bucket_id: 'a', objects: 1, bytes: 10 * GB }] }).state).toBe('ok')
    // 5 GB gap but over 10% of 6 GB billed → finding
    expect(evaluateOrphanedStorage({ billedBytes: 6 * GB, buckets: [{ bucket_id: 'a', objects: 1, bytes: 1 * GB }] }).state).toBe('finding')
    expect(evaluateOrphanedStorage({ billedBytes: null, buckets: [] }).state).toBe('unknown')
    expect(evaluateOrphanedStorage({ billedBytes: GB, buckets: null }).state).toBe('unknown')
  })
})

describe('edge_fn_unauthenticated_paid', () => {
  const paid = `Deno.serve(async (req) => {\n  const key = Deno.env.get('OPENAI_API_KEY')\n  return fetch('https://api.openai.com', { headers: { Authorization: key } })\n})`
  it('flags an open function that spends on a paid key with no auth check', () => {
    const r = evaluateUnauthenticatedPaidFunctions([{ slug: 'old-tts', verifyJwt: false, source: paid }])
    expect(r.state).toBe('finding')
    expect(r.findings[0]).toMatchObject({ severity: 'warn', target: 'old-tts' })
  })

  it('accepts an auth check, a JWT-verified function, and reads unknown when the source is missing', () => {
    expect(evaluateUnauthenticatedPaidFunctions([{ slug: 'cron', verifyJwt: false, source: `requireServiceRoleAuth(req)\n${paid}` }]).state).toBe('ok')
    expect(evaluateUnauthenticatedPaidFunctions([{ slug: 'api', verifyJwt: true, source: paid }]).state).toBe('ok')
    expect(evaluateUnauthenticatedPaidFunctions([{ slug: 'x', verifyJwt: false, source: null }]).state).toBe('unknown')
    expect(evaluateUnauthenticatedPaidFunctions(null).state).toBe('unknown')
  })
})

describe('backups', () => {
  it('reports PITR off and Storage not backed up as info; null reads unknown', () => {
    const [pitr, store] = evaluateBackups({ pitrEnabled: false, storageBytes: 5 })
    expect(pitr.findings[0].severity).toBe('info')
    expect(store.state).toBe('finding')
    const [p2, s2] = evaluateBackups({ pitrEnabled: null, storageBytes: null })
    expect([p2.state, s2.state]).toEqual(['unknown', 'unknown'])
    const [p3, s3] = evaluateBackups({ pitrEnabled: true, storageBytes: 0 })
    expect([p3.state, s3.state]).toEqual(['ok', 'ok'])
  })
})

describe('storage_not_backed_up', () => {
  it('any stored bytes are an info finding with a plain-English message and a fix', () => {
    const [, store] = evaluateBackups({ pitrEnabled: true, storageBytes: 3 * GB })
    expect(store.ruleId).toBe('storage_not_backed_up')
    expect(store.state).toBe('finding')
    expect(store.findings).toEqual([
      expect.objectContaining({
        ruleId: 'storage_not_backed_up',
        severity: 'info',
        message: expect.stringMatching(/not part of Supabase database backups/),
        fix: expect.stringMatching(/Copy important buckets/),
      }),
    ])
  })

  it('an unread size is unknown, never "nothing stored"', () => {
    const [, store] = evaluateBackups({ pitrEnabled: true, storageBytes: null })
    expect(store).toMatchObject({ state: 'unknown', findings: [] })
  })

  it('objects with no byte size still count as stored files', () => {
    expect(evaluateBackups({ pitrEnabled: true, storageBytes: 0, storageObjects: 4 })[1].state).toBe('finding')
    expect(evaluateBackups({ pitrEnabled: true, storageBytes: 0, storageObjects: 0 })[1].state).toBe('ok')
  })

  it('is wired to the Supabase connector snapshot: bucket bytes and objects, unknown without a bucket list', () => {
    const rule = (facts: Record<string, unknown>) => supabaseRadarResults(facts).find((r) => r.ruleId === 'storage_not_backed_up')
    expect(rule({ buckets: [{ bucket_id: 'avatars', objects: 10, bytes: 2_048 }] })?.state).toBe('finding')
    expect(rule({ buckets: [{ bucket_id: 'legacy', objects: 3, bytes: 0 }] })?.state).toBe('finding')
    expect(rule({ buckets: [] })?.state).toBe('ok')
    expect(rule({ buckets: null })?.state).toBe('unknown')
    expect(rule({})?.state).toBe('unknown')
  })
})

// 2026-12-29: four apps share one database, and each was told about the files of the other three.
describe('storage on a database several apps share', () => {
  const HHTP = 'hhtp', YEN = 'yen', TALK = 'talk'
  const seed = () => makeFakeDb({
    projects: [{ id: HHTP, slug: 'help-her-take-photo' }, { id: YEN, slug: 'yen-yen' }, { id: TALK, slug: 'lets-talk' }, { id: 'solo', slug: 'solo' }],
    project_settings: [...[HHTP, YEN, TALK].map((id) => ({ project_id: id, supabase_project_ref: 'shared' })), { project_id: 'solo', supabase_project_ref: 'alone' }],
    project_codebase_files: [
      { id: 'f1', project_id: HHTP, tombstoned_at: null, content_preview: "from('hhtp-events').createSignedUrl(path)" },
      { id: 'f2', project_id: HHTP, tombstoned_at: '2026-12-01T00:00:00Z', content_preview: "from('assets')" },
    ],
  } as never)
  const names = ['assets', 'hhtp-events', 'yen_yen_imports']
  const own = (id: string, ref = 'shared') => ownBuckets(seed() as never, id, ref, names)
  const rule = (ownBuckets: string[] | null) => supabaseRadarResults({ buckets: names.map((bucket_id) => ({ bucket_id, objects: 3, bytes: 9 })), ownBuckets }).find((r) => r.ruleId === 'storage_not_backed_up')

  it('knows its own buckets by its name and by its code, deleted files left out', async () => {
    expect(await own(HHTP)).toEqual(['hhtp-events'])
    expect(await own(YEN)).toEqual(['yen_yen_imports'])
    expect(await own(TALK)).toEqual([])
    expect(await own('solo', 'alone')).toBeNull()
  })

  it('speaks of an app\'s own files only, and never says "nothing stored" when it cannot tell', () => {
    expect(rule(['hhtp-events'])?.state).toBe('finding')
    expect(rule([])).toMatchObject({ state: 'unknown', findings: [], reason: expect.stringContaining('no Storage bucket in it is known to belong to this app') })
    expect(rule(null)?.state).toBe('finding')
  })
})

describe('function_grant_divergence', () => {
  const g = (over: Partial<FunctionGrantRow>): FunctionGrantRow => ({ schema: 'public', name: 'read_secret', args: 'k text', anon_execute: false, authenticated_execute: true, public_execute: false, ...over })

  it('flags the same signature open in one project and closed in another', () => {
    const r = evaluateGrantDivergence(new Map([
      ['p1', [g({ anon_execute: true })]],
      ['p2', [g({})]],
      ['p3', [g({ name: 'only_here', anon_execute: true })]],
    ]))
    expect(r.state).toBe('finding')
    expect(r.findings).toHaveLength(1)
    expect(r.findings[0].evidence).toEqual({ openIn: ['p1'], closedIn: ['p2'] })
  })

  it('is ok when grants agree and unknown with fewer than two readable projects', () => {
    expect(evaluateGrantDivergence(new Map([['p1', [g({})]], ['p2', [g({})]]])).state).toBe('ok')
    expect(evaluateGrantDivergence(new Map([['p1', [g({})]], ['p2', null]])).state).toBe('unknown')
  })
})
