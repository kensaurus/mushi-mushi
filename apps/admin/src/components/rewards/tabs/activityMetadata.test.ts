import { describe, expect, it } from 'vitest'
import { activityActionLabel, metadataPairs, readablePairs, reportOfActivity } from './activityMetadata'

const QUEST_ID = '6c0135e2-bc87-4a83-bfe1-7eb8481c1b79'

describe('metadata key labels', () => {
  it('turns snake, kebab and camel case into words', () => {
    const labels = metadataPairs({ minutes_today: 1, 'page-url': 'x', reportId: 2, '  streak__days ': 3 }).map((p) => p.label)
    expect(labels).toEqual(['minutes today', 'page url', 'report id', 'streak days'])
  })
})

describe('metadataPairs', () => {
  it('renders the feed example as key: value, not JSON', () => {
    expect(metadataPairs({ minutes_today: 6 })).toEqual([
      { key: 'minutes_today', label: 'minutes today', value: '6' },
    ])
  })

  it('formats scalars, arrays, nulls and nested objects', () => {
    expect(metadataPairs({ ok: true, tags: ['a', 'b'], gone: null, deep: { x: 1 } })).toEqual([
      { key: 'ok', label: 'ok', value: 'true' },
      { key: 'tags', label: 'tags', value: 'a, b' },
      { key: 'gone', label: 'gone', value: '—' },
      { key: 'deep', label: 'deep', value: '{"x":1}' },
    ])
  })

  it('is empty without metadata', () => {
    expect(metadataPairs(null)).toEqual([])
    expect(metadataPairs(undefined)).toEqual([])
    expect(metadataPairs({})).toEqual([])
  })

  it('leaves a quest UUID out of the feed when the quest name is present', () => {
    const pairs = metadataPairs({ quest_id: QUEST_ID, quest_name: 'Try checkout', minutes_today: 2 })
    expect(pairs.map((p) => p.value).join(' ')).not.toContain(QUEST_ID)
    expect(pairs).toEqual([
      { key: 'quest_name', label: 'quest name', value: 'Try checkout' },
      { key: 'minutes_today', label: 'minutes today', value: '2' },
    ])
  })
})

describe('ids in the feed', () => {
  it('keeps an id nothing else names', () => {
    expect(metadataPairs({ order_id: QUEST_ID }).map((p) => p.value)).toEqual([QUEST_ID])
    expect(metadataPairs({ quest_id: QUEST_ID }).map((p) => p.value)).toEqual([QUEST_ID])
  })
})

describe('activityActionLabel', () => {
  it('reads an action that is also an object method as words', () => {
    expect(activityActionLabel('constructor')).toBe('Constructor')
  })

  it('shows event names as words, and a quest by its name instead of its UUID', () => {
    expect(activityActionLabel('session_minute')).toBe('Session minute')
    expect(activityActionLabel('screen_view_unique_per_day')).toBe('New screen today')
    expect(activityActionLabel(`quest_completed:${QUEST_ID}`, { quest_id: QUEST_ID, quest_name: 'Try checkout' })).toBe('Quest: Try checkout')
    expect(activityActionLabel(`quest_completed:${QUEST_ID}`)).toBe('Quest completed')
    expect(activityActionLabel(`quest_completed:${QUEST_ID}`)).not.toContain(QUEST_ID)
  })
})

describe('what a feed row says about an activity', () => {
  const id = '3b8c6c1e-4a9a-4a52-952f-ca45991b2abe'

  it('leaves ids and the channel out of the words, and opens the report by its id', () => {
    expect(readablePairs({ report_id: id, source: 'sdk_report', minutes_today: 4 })).toEqual([{ key: 'minutes_today', label: 'minutes today', value: '4' }])
    expect(reportOfActivity({ report_id: id })).toBe(id)
  })

  it('opens nothing when the id is not one of a report', () => {
    expect(reportOfActivity({ report_id: '../settings' })).toBeNull()
    expect(reportOfActivity(null)).toBeNull()
  })
})
