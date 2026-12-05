/**
 * FILE: sdk-changelog.test.ts
 * PURPOSE: The "What changed" section of SDK upgrade PRs (P11, 2026-12-04):
 *          a React Native bump added required client members and the PR only
 *          listed version numbers.
 */

import { describe, expect, it } from 'vitest'
import {
  buildChangesSection,
  fetchChangesSection,
  mayNeedCodeChange,
  parseChangesetChangelog,
  releasesBetween,
} from '../../supabase/functions/_shared/sdk-changelog.ts'

const RN = [
  '# @mushi-mushi/react-native',
  '',
  '## 0.26.1',
  '',
  '### Patch Changes',
  '',
  '- 0c06725: Dependency updates. The floating button no longer casts its style.',
  '',
  '## 0.26.0',
  '',
  '### Minor Changes',
  '',
  "- 333a425: - **The console's colour reaches React Native apps.** The SDK reads widget settings.",
  '',
  '### Patch Changes',
  '',
  '- Updated dependencies [48f44f6]',
  '  - @mushi-mushi/web@1.39.1',
  '',
  '## 0.25.0',
  '',
  '### Minor Changes',
  '',
  '- fd05f9a: **`setDiagnosticsProvider()`** attaches your app\'s own diagnostics',
  '  at the moment the reporter presses Send.',
  '',
  '  React Native also gets:',
  '  - **`loadMyReports()`.** It resolves `null` when the list could not be loaded.',
  '',
  '## 0.24.7',
  '',
  '### Patch Changes',
  '',
  '- abc1234: An older fix.',
  '',
].join('\n')

describe('parseChangesetChangelog', () => {
  const releases = parseChangesetChangelog(RN)

  it('reads versions, kinds and one line per entry, without hashes or emphasis', () => {
    expect(releases.map((r) => r.version)).toEqual(['0.26.1', '0.26.0', '0.25.0', '0.24.7'])
    expect(releases[2].changes).toEqual([
      { kind: 'Minor', text: "`setDiagnosticsProvider()` attaches your app's own diagnostics at the moment the reporter presses Send." },
      { kind: 'Minor', text: '`loadMyReports()`. It resolves `null` when the list could not be loaded.' },
    ])
  })

  it('drops "Updated dependencies" and its package@version lines', () => {
    expect(releases[1].changes).toEqual([{ kind: 'Minor', text: "The console's colour reaches React Native apps. The SDK reads widget settings." }])
  })
})

describe('releasesBetween', () => {
  it('keeps versions after `from`, up to and including `to`', () => {
    const r = releasesBetween(parseChangesetChangelog(RN), '0.24.7', '0.26.1')
    expect(r.map((x) => x.version)).toEqual(['0.26.1', '0.26.0', '0.25.0'])
  })
})

describe('mayNeedCodeChange', () => {
  it('flags every major, and minors below 1.0 only', () => {
    expect(mayNeedCodeChange('Major', '2.0.0')).toBe(true)
    expect(mayNeedCodeChange('Minor', '0.25.0')).toBe(true)
    expect(mayNeedCodeChange('Minor', '1.40.0')).toBe(false)
    expect(mayNeedCodeChange('Patch', '0.26.1')).toBe(false)
  })
})

describe('buildChangesSection', () => {
  it('leads with the entries that may need code changes and names the new members', () => {
    const releases = releasesBetween(parseChangesetChangelog(RN), '0.24.7', '0.26.1')
    const md = buildChangesSection([{ package: '@mushi-mushi/react-native', from: '0.24.7', to: '0.26.1', releases }])
    expect(md).toContain('**`@mushi-mushi/react-native` 0.24.7 → 0.26.1**')
    expect(md).toContain('- May need code changes:')
    expect(md).toContain('0.25.0 (minor): `loadMyReports()`')
    expect(md).toContain('0.25.0 (minor): `setDiagnosticsProvider()`')
    expect(md).toContain('1 other fix and improvement.')
    expect(md).toContain('must add any new members')
  })

  it('names a changelog it could not read instead of saying nothing changed', () => {
    const md = buildChangesSection([{ package: '@mushi-mushi/web', from: '1.35.0', to: '1.40.0', releases: null }])
    expect(md).toContain('Not checked: the changelog for `@mushi-mushi/web` could not be read.')
    expect(md).not.toContain('No API changes')
  })

  it('is empty when nothing was bumped', () => {
    expect(buildChangesSection([])).toBe('')
  })
})

describe('fetchChangesSection', () => {
  it('reads each package once from the public SDK repo', async () => {
    const urls: string[] = []
    const md = await fetchChangesSection(
      [
        { package: '@mushi-mushi/react-native', from: '0.24.7', to: '0.26.1' },
        { package: '@mushi-mushi/react-native', from: '0.24.7', to: '0.26.1' },
      ],
      async (url) => {
        urls.push(url)
        return RN
      },
    )
    expect(urls).toEqual(['https://raw.githubusercontent.com/kensaurus/mushi-mushi/master/packages/react-native/CHANGELOG.md'])
    expect(md).toContain('loadMyReports')
  })

  it('a failed read becomes "Not checked"', async () => {
    const md = await fetchChangesSection([{ package: '@mushi-mushi/web', from: '1.0.0', to: '1.1.0' }], async () => null)
    expect(md).toContain('Not checked')
  })
})
