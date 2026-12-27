import { describe, expect, it } from 'vitest'
import { canRegenerate, contentLanguage, contentPlace, contentReasonWords, contentState, contentTitle, regenerationScores, regenerationUnanswered } from './contentIssues'

const HASH = 'a1b2c3d4'.repeat(8)
const NOW = Date.parse('2026-12-24T12:00:00Z')

describe('a content check in words', () => {
  it('has a name of its own: the key a person wrote, else what the app says, else what it is', () => {
    const t = { content_type: 'word_thumbnail', source_description: null }
    expect(contentTitle({ ...t, content_key: 'reduplication-patterns' })).toBe('reduplication-patterns')
    expect(contentTitle({ ...t, content_key: 'lesson-42:en' })).toBe('lesson-42')
    expect(contentTitle({ ...t, content_key: `${HASH}:vi`, source_description: '\n**Word:** xin chào\nmore' })).toBe('Word: xin chào')
    // 25 rows said one sentence and a row id: the start of the id tells them apart.
    expect(contentTitle({ ...t, content_key: `${HASH}:vi`, source_description: 'Review queue item a1b2c3d4-0000-4000-8000-000000000001' })).toBe('Review queue item a1b2c3d4')
    // A hash is nobody's name.
    expect(contentTitle({ ...t, content_key: `${HASH}:vi` })).toBe('Word thumbnail in Vietnamese')
    expect(contentTitle({ ...t, content_key: '' })).toBe('Word thumbnail')
    expect(contentTitle({ ...t, content_key: '', source_description: 'x'.repeat(200) })).toHaveLength(120)
    expect(contentLanguage(`${HASH}:xx`)).toBe('XX')
    expect(contentLanguage('blue-mug')).toBeNull()
  })

  it('says why it is here with the number that says how bad', () => {
    const none = { judge_score: null, avg_star: null, downvote_ratio: null, flag_count: 0 }
    expect(contentReasonWords({ ...none, reason: 'low_judge_score', judge_score: 0.234 })).toBe('Low score, 23%')
    expect(contentReasonWords({ ...none, reason: 'low_judge_score', judge_score: 0.234, flag_count: 2 })).toBe('Low score, 23%, 2 flags')
    expect(contentReasonWords({ ...none, reason: 'user_flag', flag_count: 1, judge_score: 0.9 })).toBe('User flagged, 1 flag')
    expect(contentReasonWords({ ...none, reason: 'low_star_rating', avg_star: 2.14 })).toBe('Low stars, 2.1 of 5')
    expect(contentReasonWords({ ...none, reason: 'high_downvote_ratio', downvote_ratio: 0.62 })).toBe('Many downvotes, 38% like it')
    expect(contentReasonWords({ ...none, reason: 'something_new' })).toBe('something_new')
  })

  it('says where it stands, and lets a regeneration without an answer be asked again after 15 minutes', () => {
    const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
    const open = { status: 'open', regen_status: null, regen_requested_at: null }
    expect(contentState(open, NOW)).toEqual({ status: 'waiting', label: 'Open' })
    expect(contentState({ ...open, status: 'in_review' }, NOW).label).toBe('In review')
    expect(contentState({ ...open, regen_status: 'failed' }, NOW)).toEqual({ status: 'failed', label: 'Regeneration failed' })
    expect(contentState({ ...open, status: 'resolved', regen_status: 'completed' }, NOW).status).toBe('passed')
    expect(contentState({ ...open, status: 'dismissed' }, NOW).status).toBe('cancelled')
    const asked = { status: 'regenerating', regen_status: 'running', regen_requested_at: at(3) }
    expect(contentState(asked, NOW).status).toBe('running')
    expect(canRegenerate(asked, NOW)).toBe(false)
    const silent = { ...asked, regen_requested_at: at(16) }
    expect(regenerationUnanswered(silent, NOW)).toBe(true)
    expect(contentState(silent, NOW).label).toBe('No answer')
    expect(canRegenerate(silent, NOW)).toBe(true)
    expect(canRegenerate(open, NOW)).toBe(true)
    expect(canRegenerate({ ...open, status: 'dismissed' }, NOW)).toBe(false)
  })

  it('reads the scores of a new version, and links only a web address', () => {
    expect(regenerationScores({ old_score: 0.3, new_score: 0.8, action: 'promoted' })).toEqual({ before: 0.3, after: 0.8, live: true })
    expect(regenerationScores({ old_score: 0.3, new_score: 0.2, action: 'rejected' })!.live).toBe(false)
    expect(regenerationScores({ error: 'x' })).toBeNull()
    expect(regenerationScores(null)).toBeNull()
    expect(contentPlace({ source_deeplink: 'https://a.example/1' })).toBe('https://a.example/1')
    expect(contentPlace({ source_deeplink: 'javascript:alert(1)' })).toBeNull()
    expect(contentPlace({ source_deeplink: null })).toBeNull()
  })
})
