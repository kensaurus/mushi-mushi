/**
 * spec-drift posts its result with a commit sha, and Mushi check reads only
 * the result for the exact pull request head it checks. On a pull_request
 * event GITHUB_SHA is GitHub's test merge commit, which never matches, so
 * the default is the pull request's head sha from the event payload.
 */
import { describe, expect, it } from 'vitest'
import { defaultCommitSha } from './spec-drift.js'

const HEAD = 'a'.repeat(40)
const MERGE = 'b'.repeat(40)
const payload = JSON.stringify({ pull_request: { head: { sha: HEAD } } })

describe('defaultCommitSha', () => {
  it('a pull request uses its head sha, not the test merge commit', () => {
    expect(defaultCommitSha({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: '/e.json', GITHUB_SHA: MERGE }, () => payload)).toBe(HEAD)
    expect(defaultCommitSha({ GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: '/e.json', GITHUB_SHA: MERGE }, () => payload)).toBe(HEAD)
  })

  it('a push uses GITHUB_SHA', () => {
    expect(defaultCommitSha({ GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: '/e.json', GITHUB_SHA: MERGE }, () => payload)).toBe(MERGE)
  })

  it('an unreadable or odd payload falls back to GITHUB_SHA', () => {
    expect(defaultCommitSha({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: '/e.json', GITHUB_SHA: MERGE }, () => { throw new Error('ENOENT') })).toBe(MERGE)
    expect(defaultCommitSha({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: '/e.json', GITHUB_SHA: MERGE }, () => '{"pull_request":{"head":{"sha":"main"}}}')).toBe(MERGE)
    expect(defaultCommitSha({})).toBeUndefined()
  })
})
