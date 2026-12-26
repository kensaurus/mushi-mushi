/**
 * FILE: screens.parts.test.ts
 * PURPOSE: A dropped folder goes in as ONE check and the server reviews it.
 *          More screens than one request takes are sent in parts of 60 (live
 *          re-score 2026-12-04: a 74-screen console had to drop 14 pages): the
 *          first part opens the check for every screen, later parts add to it.
 *          Then this page only asks how far its own check is (report
 *          7e8b054a): it scores nothing, groups nothing and closes nothing, so
 *          it may be closed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const RUN = '20261204-120000-ab12'
const REVIEW = `/v1/admin/projects/p1/ux-upload-review/${RUN}`
type Answer = { ok: boolean; data?: unknown; error?: { code: string; message: string } }
const calls = vi.hoisted(() => [] as Array<{ path: string; body: Record<string, unknown> }>)
const server = vi.hoisted(() => ({ start: [] as Answer[], status: [] as Answer[], asked: 0 }))
vi.mock('./supabase', () => ({
  apiFetch: vi.fn(async (path: string) => {
    calls.push({ path, body: {} })
    server.asked++
    // The last answer repeats.
    return server.status.length > 1 ? server.status.shift() : server.status[0]
  }),
  apiFetchMutate: vi.fn(async (path: string, opts: { method?: string; body?: string }) => {
    const body = opts.body ? (JSON.parse(opts.body) as Record<string, unknown>) : {}
    calls.push({ path, body })
    if (path === '/v1/ux/captures') {
      const pages = body.pages as Array<{ facts: { key: string } }>
      return { ok: true, data: { runId: RUN, uploads: pages.map((p) => ({ page: p.facts.key, name: `${p.facts.key}/settled.png`, signedUrl: `https://storage.example/${p.facts.key}` })) } }
    }
    if (path.endsWith('/start')) return server.start.shift() ?? { ok: true, data: {} }
    return { ok: true, data: {} }
  }),
}))

import { reviewSentFolder, uploadParts, uploadScreens, type UploadProgress } from './screens'

const screen = (i: number) => ({ key: `/p${i}`, file: new Blob(['x']) as unknown as File, shotHash: i.toString(16).padStart(16, '0'), facts: { key: `/p${i}`, path: `/p${i}`, label: `Page ${i}`, viewport: { width: 390, height: 844 } } as never })
const at = (over: Record<string, unknown> = {}): Answer => ({ ok: true, data: { status: 'running', phase: 'reviewing', total: 2, scored: 0, waiting: 2, notReviewed: 0, failures: [], error: null, ...over } })
const done = (over: Record<string, unknown> = {}) => at({ status: 'done', phase: 'ended', scored: 2, waiting: 0, ...over })
const refused = (code: string, message = 'No.'): Answer => ({ ok: false, error: { code, message } })
const paths = () => calls.map((c) => c.path)

let steps: UploadProgress[]
/** Send, letting the waits between two questions pass. */
async function send(n: number) {
  const out = uploadScreens('p1', [...Array(n).keys()].map(screen), { platform: 'web' }, (p) => steps.push(p)).then(
    (value) => ({ value, error: null }),
    (error: Error) => ({ value: null, error }),
  )
  await vi.runAllTimersAsync()
  return out
}

beforeEach(() => {
  vi.useFakeTimers()
  calls.length = 0
  steps = []
  Object.assign(server, { start: [], status: [done()], asked: 0 })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a folder sent as one check', () => {
  it('splits into parts of 60, in order', () => {
    expect(uploadParts([...Array(130).keys()]).map((p) => p.length)).toEqual([60, 60, 10])
    expect(uploadParts([1, 2]).length).toBe(1)
  })

  it('sends 130 screens as one check the server reviews, and starts it once every picture is stored', async () => {
    server.status = [done({ total: 130, scored: 130 })]
    const { value } = await send(130)
    const posts = calls.filter((c) => c.path === '/v1/ux/captures')
    expect(posts.map((c) => (c.body.pages as unknown[]).length)).toEqual([60, 60, 10])
    expect(posts[0]!.body).toMatchObject({ totalPages: 130, review: 'server' })
    expect(posts[0]!.body.runId).toBeUndefined()
    expect(posts.slice(1).every((c) => c.body.runId === RUN && c.body.totalPages === undefined && c.body.review === undefined)).toBe(true)
    // Each picture's hash goes with it, so an unchanged screen reuses its review.
    expect((posts[2]!.body.pages as Array<{ shotHash?: string }>)[9]!.shotHash).toBe((129).toString(16).padStart(16, '0'))
    expect(fetch).toHaveBeenCalledTimes(130)
    expect(paths().slice(3)).toEqual([`${REVIEW}/start`, REVIEW])
    expect(value).toEqual({ runId: RUN, reviewed: 130, errors: [] })
  })

  it('leaves the reviewing, the summary and the close to the server', async () => {
    server.status = [at(), at({ scored: 1, waiting: 1 }), at({ scored: 2, waiting: 0 }), done()]
    const { value } = await send(2)
    expect(paths().some((p) => /ux-scorecard/.test(p))).toBe(false)
    expect(steps.map((s) => `${s.step} ${s.done}/${s.total}`)).toEqual(['sending 0/2', 'uploading 1/2', 'uploading 2/2', 'reviewing 0/2', 'reviewing 0/2', 'reviewing 1/2', 'grouping 2/2', 'done 2/2'])
    expect(value!.reviewed).toBe(2)
  })
})

it('a picture that does not get there ends the check in our words, not the browser\'s', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
  await expect(uploadScreens('p1', [screen(1)], { platform: 'web' }, () => {})).rejects.toThrow('The upload stopped before it finished. Try again.')
})

describe('what this page says at the end', () => {
  it('counts what the server saved and names each screen it left out, and why', async () => {
    server.status = [done({ scored: 1, notReviewed: 1, failures: [{ label: 'Page 1', why: 'The model did not answer.' }] })]
    expect((await send(2)).value).toEqual({ runId: RUN, reviewed: 1, errors: ['Page 1: The model did not answer.'] })
  })

  it('says a check failed or was stopped', async () => {
    server.status = [at({ status: 'failed', scored: 0, error: 'No screen was reviewed.' })]
    expect((await send(2)).value).toMatchObject({ reviewed: 0, errors: ['No screen was reviewed.'] })
    server.status = [at({ status: 'stopped', scored: 1 })]
    expect((await send(2)).value).toMatchObject({ reviewed: 1, errors: ['The review was stopped.'] })
  })
})

describe('when an answer is lost', () => {
  it('asks again over a short break, and gives up after 6 in a row without calling the review failed', async () => {
    server.status = [refused('NETWORK'), refused('NETWORK'), at(), refused('NETWORK'), done()]
    expect((await send(2)).value).toMatchObject({ reviewed: 2, errors: [] })
    server.status = [refused('NETWORK', 'The connection was lost.')]
    server.asked = 0
    const { value } = await send(2)
    expect(server.asked).toBe(6)
    expect(value).toEqual({ runId: RUN, reviewed: null, errors: ['The connection was lost. The review goes on: open it from Past checks.'] })
  })

  it('stops asking at once when asking again cannot help', async () => {
    server.status = [refused('FORBIDDEN', 'Not a member of this app.')]
    expect((await send(2)).value!.reviewed).toBeNull()
    expect(server.asked).toBe(1)
  })

  it('asks a second time for a start whose answer was lost', async () => {
    server.start = [refused('NETWORK')]
    expect((await send(2)).value!.reviewed).toBe(2)
    expect(paths().filter((p) => p.endsWith('/start'))).toHaveLength(2)
  })
})

describe('when every picture is saved but the review does not start', () => {
  it('keeps the check, and starts it later without sending a picture again', async () => {
    server.start = [refused('UPSTREAM_ERROR', 'Try again in a moment.'), refused('UPSTREAM_ERROR', 'Try again in a moment.')]
    const { value, error } = await send(2)
    expect(error).toBeNull()
    expect(value).toEqual({ runId: RUN, reviewed: null, errors: ['Try again in a moment.'], notStarted: true })
    expect(paths()).not.toContain(`${REVIEW}/stop`)

    calls.length = 0
    vi.mocked(fetch).mockClear()
    const again = reviewSentFolder('p1', RUN, 2, (p) => steps.push(p))
    await vi.runAllTimersAsync()
    expect(await again).toEqual({ runId: RUN, reviewed: 2, errors: [] })
    expect(paths()).toEqual([`${REVIEW}/start`, REVIEW])
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('when the pictures do not all arrive', () => {
  it('ends the check, so it does not hold the budget, and says which screen failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: !url.endsWith('/p1'), status: 500 })))
    const { error } = await send(2)
    expect(error!.message).toBe('Screen /p1 was not stored (500). Try again.')
    expect(paths().at(-1)).toBe(`${REVIEW}/stop`)
    expect(paths()).not.toContain(`${REVIEW}/start`)
  })

  it('ends it as well when the server finds a picture missing', async () => {
    server.start = [refused('UPLOAD_INCOMPLETE', '1 of 2 pictures did not arrive.')]
    const { error } = await send(2)
    expect(error!.message).toBe('1 of 2 pictures did not arrive.')
    expect(paths().filter((p) => p.startsWith(REVIEW))).toEqual([`${REVIEW}/start`, `${REVIEW}/stop`])
  })
})
