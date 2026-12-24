/**
 * FILE: packages/server/src/__tests__/phone-update.test.ts
 * PURPOSE: Which reports come from a phone app, which ops events are phone updates, and which
 *          update is the first to contain a fix (phone-update.ts, fix-live.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { firstUpdateWith } from '../../supabase/functions/_shared/fix-live.ts'
import { phoneUpdates, reportPhonePlatform, updatesAfter, type PhoneUpdateEvent } from '../../supabase/functions/_shared/phone-update.ts'

describe('reportPhonePlatform', () => {
  it.each([
    [{ platform: 'ios', url: '' }, 'ios'],
    [{ platform: 'ios-native' }, 'ios'],
    [{ platform: 'android', url: '/account' }, 'android'],
    [{ platform: 'iPhone', url: 'capacitor://localhost/settings' }, 'ios'],
    [{ platform: 'Linux aarch64', url: 'https://localhost/settings', userAgent: 'Mozilla/5.0 (Linux; Android 15)' }, 'android'],
    // The website, on a phone and with the native bridge in its bundle.
    [{ platform: 'iPhone', url: 'https://app.example.com/', native: { capacitor: true } }, null],
    // A dev server, an import, a script, nothing.
    [{ platform: 'Win32', url: 'http://localhost:5173/' }, null],
    [{ platform: 'java', url: 'https://example.sentry.io/issues/1/' }, null],
    [{ platform: 'manual' }, null],
    [{}, null],
    [null, null],
  ])('%j is %s', (environment, platform) => {
    expect(reportPhonePlatform(environment)).toBe(platform)
  })
})

const event = (facts: Array<[string, string]>, over: Partial<PhoneUpdateEvent> = {}): PhoneUpdateEvent => ({
  project_id: 'p1',
  facts: facts.map(([label, value]) => ({ label, value })),
  url: 'https://github.com/acme/app/actions/runs/42',
  occurred_at: '2026-12-23T14:31:20Z',
  ...over,
})

describe('phoneUpdates', () => {
  it('reads the platforms and the run, oldest first', () => {
    const both = event([['Platform', 'iOS and Android'], ['Channel', 'production'], ['Rollout', 'every install at once']])
    const android = event([['Platform', 'Android']], { occurred_at: '2026-12-22T00:00:00Z', url: 'https://github.com/acme/app/actions/runs/41/job/7' })
    expect(phoneUpdates([both, android])).toEqual([
      { projectId: 'p1', at: '2026-12-22T00:00:00Z', runId: '41', platforms: ['android'], commit: null },
      { projectId: 'p1', at: '2026-12-23T14:31:20Z', runId: '42', platforms: ['ios', 'android'], commit: null },
    ])
  })

  it('leaves out a web deploy, another channel, a partial rollout, and an event with no run or app', () => {
    const production: Array<[string, string]> = [['Platform', 'iOS']]
    expect(phoneUpdates([
      event([['Version', '1.2.0']]),
      event([['Platform', 'Web']]),
      event([...production, ['Channel', 'preview']]),
      event([...production, ['Rollout', '20% of installs first']]),
      event(production, { url: 'https://example.com/releases/1' }),
      event(production, { url: null }),
      event(production, { project_id: null }),
      event([], { facts: null }),
    ])).toEqual([])
    expect(phoneUpdates([event([...production, ['Rollout', '100% of installs']])])).toHaveLength(1)
  })
})

describe('firstUpdateWith', () => {
  const update = (at: string, commit: string | null, platforms: Array<'ios' | 'android'> = ['ios', 'android'], projectId = 'p1') => ({ projectId, at, runId: '1', platforms, commit })
  const shipped = '2026-12-20T10:00:00Z'

  it('takes only later updates of the same app and platform', () => {
    const all = [update('2026-12-20T09:00:00Z', 'a'), update('2026-12-20T11:00:00Z', 'b', ['ios']), update('2026-12-20T12:00:00Z', 'c', ['android'], 'p2'), update('2026-12-20T13:00:00Z', 'd')]
    expect(updatesAfter(all, 'p1', 'android', shipped).map((u) => u.commit)).toEqual(['d'])
    expect(updatesAfter(all, 'p1', 'android', null)).toEqual([])
  })

  it('the first one that contains the merge; an update built before it is skipped', async () => {
    const updates = [update('2026-12-20T10:05:00Z', 'aaaaaaa1'), update('2026-12-20T12:00:00Z', 'bbbbbbb2'), update('2026-12-20T14:00:00Z', 'ccccccc3')]
    const contains = vi.fn(async (c: string) => c !== 'aaaaaaa1')
    expect(await firstUpdateWith('fffffff9', shipped, updates, contains)).toBe('2026-12-20T12:00:00Z')
    expect(await firstUpdateWith('fffffff9', shipped, updates, async () => null)).toBeNull()
    // Its run is not known yet: no commit, no claim.
    expect(await firstUpdateWith('fffffff9', shipped, [update('2026-12-20T12:00:00Z', null)], contains)).toBeNull()
  })
})
