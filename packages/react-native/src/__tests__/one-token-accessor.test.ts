/**
 * Every person-scoped call reads the reporter token through the owner's
 * `token()`: a stray `reporterTokenRef.current` would hand the last person's
 * token to whoever holds the device before they sign in.
 */
import { describe, expect, it } from 'vitest'

// No Node types in this package (React Native): load fs as the dist checks do.
const fs = (await import('node:fs' as string)) as { readFileSync: (p: string, enc: 'utf8') => string }
// Vitest runs from the package folder.
const src = (rel: string) => fs.readFileSync(`src/${rel}`, 'utf8')

describe('the reporter token', () => {
  it('is read only by the code that loads it and by the owner', () => {
    const provider = src('provider.tsx')
    const load = provider.indexOf('Load or create a stable per-install reporter token')
    const loadEnd = provider.indexOf('})().catch(() => {})', load)
    expect(load).toBeGreaterThan(0)
    const outsideLoad = provider.slice(0, load) + provider.slice(loadEnd)
    expect(outsideLoad.match(/reporterTokenRef\.current|reporterTokenReadyRef\.current\b(?!\.then\(\(\) => maybeShowToast)/g) ?? []).toEqual([])
    for (const file of ['components/MushiBottomSheet.tsx', 'analytics/session-tracker.ts']) {
      expect(src(file)).not.toMatch(/loadReporterToken|reporterTokenRef/)
    }
  })
})
