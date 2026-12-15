import { describe, expect, it } from 'vitest'
import { shortGroupName, splitReportCount } from './groupName'

// Text walls round 3 (2026-12-15): "Group: …" titles read as 18-word sentences on the map.
describe('shortGroupName', () => {
  it('drops the stored "Group:" prefix and cuts long names', () => {
    expect(shortGroupName('Group: captureMessage')).toBe('captureMessage')
    const long = shortGroupName('Group: Cloud API failure: hhtp-manage-friends Error type: offline Route: hhtp-manage-friends', 30)
    expect(long.length).toBe(30)
    expect(long.endsWith('…')).toBe(true)
    expect(long.startsWith('Cloud API failure')).toBe(true)
  })
})

describe('splitReportCount', () => {
  it('splits the report count off a map label', () => {
    expect(splitReportCount('Group: Flip mirrors… (2 reports)')).toEqual({ name: 'Group: Flip mirrors…', count: 2 })
    expect(splitReportCount('src/app.tsx')).toEqual({ name: 'src/app.tsx', count: null })
  })
})
