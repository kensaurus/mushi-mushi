import { describe, expect, it } from 'vitest'
import { countsVisits, readYesNo, snippetWith, visitSettingsIn, visitsNote, visitsSetting } from './count-visits.js'
import { FRAMEWORK_IDS, FRAMEWORKS } from './detect.js'
import { injectSnippet, markerBlock } from './snippet-inject.js'

const asked = FRAMEWORK_IDS.filter(countsVisits)

describe('the answer to "Count visits?"', () => {
  it('needs a typed yes or no: Enter alone is no answer', () => {
    expect([' Yes ', 'y', 'NO', 'n'].map(readYesNo)).toEqual([true, true, false, false])
    for (const typed of ['', undefined, 'maybe', 'yes please']) expect(readYesNo(typed)).toBeNull()
  })

  it('a no sends nothing until the owner records', () => {
    expect(visitsSetting(true, 'react', null)).toEqual(['trackSessions', 'true'])
    expect(visitsSetting(false, 'react', '1.40.0')).toEqual(['trackSessions', "'on-demand'"])
    expect(visitsSetting(false, 'expo', '0.29.0')).toEqual(['trackSessions', "'on-demand'"])
    expect(visitsSetting(false, 'expo', null)).toEqual(['trackSessions', "'on-demand'"])
  })

  it('a no is a plain false for an installed SDK that would read on-demand as "count"', () => {
    // A -next build of 0.29.0 can be older than the commit that brought 'on-demand'.
    for (const old of ['0.28.1', '0.9.0', '', '0.29.0-next.20261224120000']) expect(visitsSetting(false, 'react-native', old), old).toEqual(['trackSessions', 'false'])
  })
})

describe('the setting in the snippet', () => {
  it.each(asked)('%s: once, right after the key or the settings that hold it', (id) => {
    const native = id === 'expo' || id === 'react-native'
    const plain = FRAMEWORKS[id].snippet()
    const code = snippetWith(FRAMEWORKS[id], [['trackSessions', "'on-demand'"]])
    const setting = native ? "trackSessions={'on-demand'}" : "trackSessions: 'on-demand'"
    expect(code.split(setting)).toHaveLength(2)
    // Nothing else changed, and it follows the key with only a comma, a brace or space between.
    const [before = '', after = ''] = code.split(setting)
    expect(before).toMatch(native ? /apiKey=\{[^\n]+\}\s+$/ : /(?:\bapiKey: [^,\n]+|\.\.\.mushi),\s+$/)
    expect((before + after).replace(/[\s,]/g, '')).toBe(plain.replace(/[\s,]/g, ''))
  })

  it('without an answer the snippet is exactly what it was', () => {
    for (const id of FRAMEWORK_IDS) expect(snippetWith(FRAMEWORKS[id])).toBe(FRAMEWORKS[id].snippet())
  })
})

describe('a second run keeps the visit settings of the block', () => {
  const refreshed = (settings: string) => {
    const source = injectSnippet('app()\n', FRAMEWORKS.vanilla.snippet().replace(/^( +apiKey: .+)$/m, `$1\n${settings}`))
    return visitSettingsIn(markerBlock(source) ?? '')
  }

  it('as written, also over several lines', () => {
    expect(refreshed("  trackSessions: 'on-demand',")).toEqual([['trackSessions', "'on-demand'"]])
    expect(refreshed('  analytics: {\n    enabled: false,\n    extra: { a: 1 },\n  },')).toEqual([
      ['analytics', '{\n    enabled: false,\n    extra: { a: 1 },\n  }'],
    ])
    expect(refreshed('  trackSessions: false')).toEqual([['trackSessions', 'false']])
  })

  it('without the comment behind it: the comma would land in the comment and break the file', () => {
    const kept = refreshed("  analytics: { host: 'https://a.test' }, // ours\n  trackSessions: false // no visits")
    expect(kept).toEqual([['trackSessions', 'false'], ['analytics', "{ host: 'https://a.test' }"]])
    expect(visitsNote('react', kept)).toContain('counts no visits: your settings')
  })

  it('reads the props of a React Native app too', () => {
    for (const prop of ["trackSessions={'on-demand'}", 'trackSessions="on-demand"']) {
      expect(visitsNote('expo', visitSettingsIn(`<MushiProvider apiKey={key}\n  ${prop}\n>`)), prop).toContain('counts no visits. To record some')
    }
    expect(visitsNote('expo', visitSettingsIn('<MushiProvider analytics={{ enabled: false }}>'))).toContain('counts no visits: your settings')
    expect(visitSettingsIn('<MushiProvider trackSessions={false} x={1}>')).toEqual([['trackSessions', 'false']])
  })

  it('not a setting that is commented out', () => {
    expect(refreshed('  // trackSessions: false,')).toEqual([])
    expect(markerBlock('app()\n')).toBeNull()
  })
})

describe('the last line about visits', () => {
  it('says what this app does', () => {
    expect(visitsNote('react')).toContain('counts visits. Say so in your privacy page, or turn it off')
    expect(visitsNote('react', [['trackSessions', 'true']])).toContain('counts visits, as you chose')
    expect(visitsNote('react', [['trackSessions', "'on-demand'"]])).toContain('counts no visits. To record some')
    expect(visitsNote('react', [['trackSessions', 'false']])).toContain('counts no visits: your settings')
    expect(visitsNote('react', [['analytics', '{ enabled: false }']])).toContain('counts no visits: your settings')
    expect(visitsNote('react', [['analytics', "{ consent: 'required' }"]])).toContain('or turn it off')
  })

  it('says nothing where the SDK counts none', () => {
    expect(asked).toContain('react-native')
    for (const id of ['express', 'node', 'capacitor'] as const) expect(visitsNote(id)).toBeNull()
  })
})
