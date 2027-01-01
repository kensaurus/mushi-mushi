import { describe, expect, it } from 'vitest'
import { bugTitle, plainTitle, plainTitleOr } from './plainTitle'

const PLAIN_TITLE_MAX = 80

// The shape of the nine "Revert …" PRs the live walk found (2026-12-01).
const AGENT_MESSAGE = [
  '**Fixed the e2e flake** in `apps/web/tests/checkout.spec.ts` by waiting for the `cart` request before clicking Pay.',
  '',
  'What changed:',
  '1. **`checkout.spec.ts`**: waits for the response.',
  '- `npm run test:e2e` passes.',
].join('\n')

describe('plainTitle', () => {
  it('turns a revert PR titled with a whole agent message into one plain line', () => {
    const title = plainTitle(`Revert "${AGENT_MESSAGE}"`)
    expect(title.startsWith('Revert: Fixed the e2e flake')).toBe(true)
    expect(title).not.toMatch(/[*`"\n]/)
    expect(title.length).toBeLessThanOrEqual(PLAIN_TITLE_MAX)
  })

  it('cuts at the first sentence, then at a word with an ellipsis', () => {
    expect(plainTitle(AGENT_MESSAGE)).toBe('Fixed the e2e flake in apps/web/tests/checkout.spec.ts by waiting for the cart…')
  })

  it('keeps short titles, drops a trailing full stop, skips version numbers', () => {
    expect(plainTitle('fix(cart): prevent double submit')).toBe('fix(cart): prevent double submit')
    expect(plainTitle('Prevent double submit on Pay.')).toBe('Prevent double submit on Pay')
    expect(plainTitle('Bump the SDK to 1.2.3 for the new crash filter')).toBe('Bump the SDK to 1.2.3 for the new crash filter')
  })

  it('strips headings, quotes, links and __emphasis__', () => {
    expect(plainTitle('## __Fix__ the [cart](https://example.com) total')).toBe('Fix the cart total')
    expect(plainTitle('> quoted title')).toBe('quoted title')
  })

  // Scorecard 2026-12-02: Fixes rows showed "Title. — Description…" as one clipped line.
  it('cuts a bug summary at the dash, and leaves a PR title with a dash whole', () => {
    expect(bugTitle('Small icon-only controls are hard to identify — The controls are small icons')).toBe('Small icon-only controls are hard to identify')
    expect(bugTitle('Across 12 pages, the copy control is an icon only. — The control is an icon')).toBe('Across 12 pages, the copy control is an icon only')
    expect(bugTitle('A — b')).toBe('A — b')
    expect(bugTitle('Known security hole in ws 7.5.14: upgrade to 7.5.16')).toBe('ws 7.5.14 → 7.5.16: known security hole')
    expect(plainTitle('release: b10 — density, Cursor lanes')).toBe('release: b10 — density, Cursor lanes')
  })

  it('honours a smaller cap', () => {
    expect(plainTitle('word '.repeat(60), 30).length).toBeLessThanOrEqual(30)
  })

  it('falls back when nothing is left', () => {
    expect(plainTitle(null)).toBe('')
    expect(plainTitleOr('  `` ', 'Untitled fix')).toBe('Untitled fix')
    expect(plainTitleOr('Real title', 'Untitled fix')).toBe('Real title')
  })
})
