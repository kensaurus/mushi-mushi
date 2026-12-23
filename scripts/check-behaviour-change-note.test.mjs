/**
 * check-behaviour-change-note: a PR that changes what Mushi does to customers'
 * apps, repos or sites needs an upgrade note in What's new.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SKIP_LINE, behaviourFiles, noteProblems } from './check-behaviour-change-note.mjs'

const FN = 'packages/server/supabase/functions/'

describe('behaviourFiles', () => {
  it('flags merge, revert, autofix, quality-gate, safety and SDK-config code, not their tests', () => {
    assert.deepEqual(
      behaviourFiles([
        { path: `${FN}_shared/gated-merge.ts`, added: '' },
        { path: `${FN}_shared/autofix-brakes.ts`, added: '' },
        { path: `${FN}_shared/quality-gate-risk.ts`, added: '' },
        { path: `${FN}_shared/sdk-config.ts`, added: '' },
        { path: `${FN}merge-queue/worker.ts`, added: '' },
        { path: `${FN}_shared/rollout-flags.ts`, added: '' },
        { path: `${FN}_shared/gated-merge.test.ts`, added: '' },
        { path: `${FN}_shared/logger.ts`, added: '' },
        { path: 'apps/admin/src/pages/HealthPage.tsx', added: '' },
      ]),
      [`${FN}_shared/gated-merge.ts`, `${FN}_shared/autofix-brakes.ts`, `${FN}_shared/quality-gate-risk.ts`, `${FN}_shared/sdk-config.ts`, `${FN}merge-queue/worker.ts`, `${FN}_shared/rollout-flags.ts`],
    )
  })

  it('flags a migration that sets a project_settings default, not one that only reads it', () => {
    const mig = 'packages/server/supabase/migrations/20261206000000_x.sql'
    assert.deepEqual(behaviourFiles([{ path: mig, added: 'alter table public.project_settings alter column autofix_mode set default \'confident\';' }]), [mig])
    assert.deepEqual(behaviourFiles([{ path: mig, added: 'alter table public.project_settings add column release_ring smallint not null default 1;' }]), [mig])
    assert.deepEqual(behaviourFiles([{ path: mig, added: 'select count(*) from public.project_settings;\n-- project_settings default stays' }]), [])
  })
})

describe('noteProblems', () => {
  const base = new Set(['old'])
  const good = { id: 'new', upgrade: { change: 'Anonymous reports wait for a member.', default: 'safer', turnOff: 'Settings > Autofix > Allow anonymous.' } }

  it('needs a new entry', () => {
    assert.equal(noteProblems(base, [{ id: 'old', upgrade: good.upgrade }]).length, 1)
  })

  it('passes with one complete upgrade block', () => {
    assert.deepEqual(noteProblems(base, [good, { id: 'old' }]), [])
  })

  it('takes a change that also reaches the apps using the feature', () => {
    assert.deepEqual(noteProblems(base, [{ id: 'new', upgrade: { ...good.upgrade, default: 'applies' } }]), [])
  })

  it('names what an incomplete block lacks', () => {
    const [p] = noteProblems(base, [{ id: 'new', upgrade: { change: 'short', default: 'maybe' } }])
    assert.match(p, /upgrade\.change/)
    assert.match(p, /upgrade\.default/)
    assert.match(p, /upgrade\.turnOff/)
  })
})

describe('PR body opt-out', () => {
  it('needs a reason of at least 10 characters', () => {
    assert.ok(SKIP_LINE.test('Fixes a typo.\nBehaviour note: none - comment-only change in gated-merge'))
    assert.ok(!SKIP_LINE.test('Behaviour note: none - typo'))
    assert.ok(!SKIP_LINE.test('No behaviour note needed'))
  })
})
