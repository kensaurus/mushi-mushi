/**
 * FILE: packages/server/src/__tests__/person-decision-writers.test.ts
 * PURPOSE: R4-2 (the lead, on the owner's delegation, 2026-12-10): no path may record a person's
 *          decision without a fresh passkey or authenticator proof. On 2026-12-09 an agent driving
 *          the owner's signed-in console recorded four "Person" rejections; a new writer added
 *          later must not reopen that.
 *
 *   1. Inventory: every Edge Function call site that writes a decision (fix_decisions through
 *      record_fix_decision or finalizeFixMerge / finalizeFixClosedUnmerged / closeFixPullRequest,
 *      fix_hold_decisions, a category confirmation, a blind label) is listed below with how it
 *      knows a person. A new call site fails this test until it is listed, with its reason.
 *   2. Minting: only two places make a decider of kind 'person': a GitHub account
 *      (deciderFromGithub, weak evidence ADR 0124 states) and a console decision with a proof id
 *      (deciderFromConsoleSignals). Every line that writes the value 'person_verified' is
 *      conditioned on a proof on that same line.
 *   3. Behaviour: every console decider without proof is unverified, never a person.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  closeDecision,
  consoleSignalsOf,
  deciderFromConsole,
  deciderFromConsoleSignals,
  mergeDecision,
} from '../../supabase/functions/_shared/fix-decisions.ts'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

const FILES = sources(FUNCTIONS).map((p) => ({ rel: relative(FUNCTIONS, p).split('\\').join('/'), lines: readFileSync(p, 'utf8').split('\n') }))
/** A comment line, or a line inside a block comment (" * …"). */
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line)

/** Calls that write a person's decision, or write one for the caller's decider. */
const WRITER = /\bdeps\.finalize\(|\brecordFixDecision\(|rpc\('record_fix_decision'|\brecordHoldDecision\(|rpc\('record_hold_decision'|\bfinalizeFixMerge\(|\bfinalizeFixClosedUnmerged\(|\bcloseFixPullRequest\(|\bcategory_confirmed_at\s*=|from\('(fix_decisions|fix_hold_decisions|breakdown_person_labels)'\)\s*\.(insert|update|upsert)\(/

/**
 * Each writing file and how it knows a person. 'proof': the file claims or spends the person's
 * proof itself (claimPersonProof / useProofItem) or is the shared writer that only passes the
 * caller's decider through. 'never_person': it records Mushi Mushi, a GitHub account, a fold
 * agent or an unverified console, never a console person.
 */
const WRITERS: Record<string, { how: 'proof' | 'never_person'; why: string }> = {
  '_shared/fix-decisions.ts': { how: 'proof', why: 'the one writer: person_verified only with the decider\'s proof id (SQL refuses one without)' },
  '_shared/fix-merge.ts': { how: 'proof', why: 'records the caller\'s decider; with none, mergeDecision mints no person (tested below)' },
  '_shared/fix-closed-unmerged.ts': { how: 'proof', why: 'records the caller\'s decider; with none, closeDecision mints no person (tested below)' },
  '_shared/fix-close.ts': { how: 'proof', why: 'passes the caller\'s decider through; none = unverified console' },
  '_shared/hold-decisions-db.ts': { how: 'proof', why: '"fine" refused without a proof id; evidence person_verified only with one' },
  '_shared/held-fix-samples-db.ts': { how: 'proof', why: 'the rest of a clean sample: accepted_sample, stored only with the proof the route claimed' },
  '_shared/fix-supersede.ts': { how: 'never_person', why: 'a newer fix supersedes an older one: mushi_policy' },
  '_shared/fix-release-ship.ts': { how: 'never_person', why: 'a release train shipped it: a fold (release_scan)' },
  '_shared/repo-housekeeping-run.ts': { how: 'never_person', why: 'repo clean-up from an approved list: mushi_policy' },
  'api/routes/fix-merge-run.ts': { how: 'proof', why: 'the console merge: decider from the request\'s proof (claimed by the route)' },
  'api/routes/pipeline.ts': { how: 'proof', why: 'pipeline Close: claimPersonProof for the listed batch, else unverified' },
  'api/routes/fix-together.ts': { how: 'never_person', why: '"ask for changes" closes the lead PR with no decider: unverified console' },
  'api/routes/held-fixes.ts': { how: 'proof', why: 'claimPersonProof; "fine" is refused without it' },
  'api/routes/breakdown-labels.ts': { how: 'proof', why: 'claimPersonProof; without it the label is console_unverified' },
  'api/routes/reports.ts': { how: 'proof', why: 'category confirmation: claimPersonProof, else console_unverified' },
  'ci-sync/index.ts': { how: 'never_person', why: 'a sweep: GitHub\'s merged_by / external' },
  'merge-queue/auto-decide.ts': { how: 'never_person', why: 'Decide for me: mushi_policy' },
  'merge-queue/worker.ts': { how: 'proof', why: 'a queued merge (deps.finalize = finalizeFixMerge): the person who queued it, verified only with the queue row\'s queued_proof_id (claimed by POST /v1/admin/merge-queue)' },
  'merge-queue/train.ts': { how: 'never_person', why: 'a release train merged (deps.finalize = finalizeFixMerge, no actor): Mushi Mushi\'s policy' },
  'webhooks-github-indexer/index.ts': { how: 'never_person', why: 'GitHub webhooks: a GitHub account at most (github_login)' },
}

describe('every path that writes a person decision is listed', () => {
  const found = new Map<string, string[]>()
  for (const f of FILES) {
    f.lines.forEach((line, i) => {
      if (isComment(line) || /export (async )?function /.test(line)) return
      if (WRITER.test(line)) found.set(f.rel, [...(found.get(f.rel) ?? []), `${f.rel}:${i + 1}`])
    })
  }

  it('the writer inventory matches the code (a new writer must be listed with its reason)', () => {
    expect([...found.keys()].sort()).toEqual(Object.keys(WRITERS).sort())
  })

  it('a "proof" writer either claims or spends a proof, or only passes its caller\'s decider through', () => {
    for (const [rel, w] of Object.entries(WRITERS)) {
      if (w.how !== 'proof') continue
      const src = FILES.find((f) => f.rel === rel)!.lines.join('\n')
      const claims = /claimPersonProof\(|useProofItem\(|proofId|req\.proof|decider/.test(src)
      expect(claims, `${rel}: ${w.why}`).toBe(true)
    }
  })

  it('the console routes that record a person read the proof', () => {
    for (const rel of ['api/routes/held-fixes.ts', 'api/routes/breakdown-labels.ts', 'api/routes/reports.ts', 'api/routes/pipeline.ts', 'api/routes/query-fixes-repo.ts', 'api/routes/approvals.ts', 'api/routes/pull-requests.ts', 'api/routes/merge-queue.ts']) {
      const src = FILES.find((f) => f.rel === rel)!.lines.join('\n')
      expect(/claimPersonProof\(|useProofItem\(/.test(src), rel).toBe(true)
    }
  })
})

describe('only a proof makes a console person', () => {
  it("kind 'agent' (an AI agent's own account) is minted in one place, and every console decider checks it first", () => {
    const sites: string[] = []
    for (const f of FILES) {
      f.lines.forEach((line, i) => {
        if (!isComment(line) && /kind: 'agent'/.test(line)) sites.push(`${f.rel}:${i + 1}`)
      })
    }
    expect(sites).toHaveLength(1)
    expect(sites[0]!.startsWith('_shared/fix-decisions.ts:')).toBe(true)
    const src = FILES.find((f) => f.rel === '_shared/fix-decisions.ts')!.lines.join('\n')
    for (const fn of ['deciderFromConsole', 'deciderFromConsoleSignals']) {
      const body = src.slice(src.indexOf(`export function ${fn}(`), src.indexOf(`export function ${fn}(`) + 400)
      expect(body, fn).toMatch(/isAgentAccount\(userId\)\) return agentDecider/)
    }
    // And no proof is ever claimed for one.
    expect(FILES.find((f) => f.rel === '_shared/person-proof-db.ts')!.lines.join('\n')).toContain("if (isAgentAccount(userId)) return { ok: false, code: 'agent_account' }")
  })

  it("kind 'person' is minted in two places only: a GitHub account and a console decision with a proof id", () => {
    const sites: string[] = []
    for (const f of FILES) {
      f.lines.forEach((line, i) => {
        if (!isComment(line) && /kind: 'person'/.test(line)) sites.push(`${f.rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(sites).toHaveLength(2)
    expect(sites.every((s) => s.startsWith('_shared/fix-decisions.ts:'))).toBe(true)
    expect(sites.find((s) => s.includes("'github_login'"))).toBeDefined()
    expect(sites.find((s) => s.includes("'person_verified'") && s.includes('proofId'))).toBeDefined()
  })

  it("every write of 'person_verified' is conditioned on a proof on the same line", () => {
    const writes: string[] = []
    for (const f of FILES) {
      f.lines.forEach((line, i) => {
        if (isComment(line)) return
        // A value written, not compared: `? 'person_verified'` or `evidence: 'person_verified'`.
        if (/\?\s*'person_verified'|evidence: 'person_verified'/.test(line)) writes.push(`${f.rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(writes.length).toBeGreaterThan(0)
    // Accepted forms: the value chosen by the proof (`proofId ? 'person_verified'`), the shared
    // writer's call, or an object only spread in when there is a proof (`proofId ? { evidence:
    // 'person_verified', …}`, the acceptance-check approval's audit row, D20, 2026-12-11).
    for (const w of writes) expect(/(proofId|proof\?\.ok)\s*\?\s*(\{\s*evidence: )?'person_verified'|evidence: 'person_verified', userId: userId \?\? null, proofId/.test(w), w).toBe(true)
  })

  it('every console decider without proof is unverified, never a person', () => {
    const plain = consoleSignalsOf({}, 'Mozilla/5.0 (Windows NT 10.0) Chrome/141.0.0.0')
    expect(deciderFromConsole('u1', false).kind).not.toBe('person')
    expect(deciderFromConsoleSignals('u1', plain).kind).not.toBe('person')
    expect(deciderFromConsoleSignals('u1', plain, null).evidence).toBe('console_unverified')
    expect(deciderFromConsoleSignals('u1', plain, '').kind).not.toBe('person')
    for (const source of ['console_merge', 'merge_queue', 'verified_auto_merge', 'release_train'] as const) {
      expect(mergeDecision({ source, actorUserId: 'u1' }).decider.kind, source).not.toBe('person')
    }
    expect(closeDecision({ source: 'console' }).decider.kind).not.toBe('person')
    expect(closeDecision({ source: 'console', foldedInto: { number: 1 } }).decider.kind).not.toBe('person')
  })
})

describe('verified reads (what a service merge of a high-risk fix needs)', () => {
  it('are written only next to a claimed proof', () => {
    const sites: string[] = []
    for (const f of FILES) {
      f.lines.forEach((line, i) => {
        if (!isComment(line) && /recordVerifiedReads\(/.test(line) && !/export async function/.test(line)) sites.push(`${f.rel}:${i + 1}`)
      })
    }
    expect(sites.map((s) => s.split(':')[0]).sort()).toEqual(['api/routes/fix-merge-run.ts', 'api/routes/held-fixes.ts', 'api/routes/merge-queue.ts'])
    for (const site of sites) {
      const [rel, n] = site.split(':')
      const lines = FILES.find((f) => f.rel === rel)!.lines
      // The proof id it records is one this request claimed: a proof check within the 8 lines above.
      const window = lines.slice(Math.max(0, Number(n) - 9), Number(n)).join('\n')
      expect(/proofId|queuedProof|proof\?\.ok/.test(window), site).toBe(true)
    }
  })

  it('every service merge reads them, never a view', () => {
    const src = (rel: string) => FILES.find((f) => f.rel === rel)!.lines.join('\n')
    expect(src('_shared/gated-merge.ts')).toContain('verifiedOnly: service || agentAccount,')
    expect(src('_shared/gated-merge.ts')).toContain('verifiedOnly: true,')
    expect(src('merge-queue/index.ts')).toContain('verifiedOnly: true')
  })
})
