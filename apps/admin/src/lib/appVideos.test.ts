import { describe, expect, it } from 'vitest'
import { downloadUrl, groupVideos, lengthText, lengthWords, type AppVideo } from './appVideos'

const v = (id: string, ref: string, createdAt: string, take: number | null = null): AppVideo => ({
  id, ref, createdAt, take, title: id, app: 'Cheezu', format: 'tall', source: 'lazycow', width: 1080, height: 1920, durationMs: 24000, bytes: 1, url: `https://files.test/${id}`,
})

describe('groupVideos', () => {
  it('makes one entry per ref, the latest upload first, the newest take first', () => {
    const groups = groupVideos([
      v('old', 'a', '2026-12-20T00:00:00Z', 1),
      v('b1', 'b', '2026-12-21T00:00:00Z'),
      v('new', 'a', '2026-12-22T00:00:00Z', 2),
    ])
    expect(groups.map((g) => [g.ref, g.takes.map((t) => t.id)])).toEqual([['a', ['new', 'old']], ['b', ['b1']]])
  })

  it('orders takes by their number, and by date when one has none', () => {
    const [counted] = groupVideos([v('t1-sent-late', 'a', '2026-12-22T00:00:00Z', 1), v('t2', 'a', '2026-12-21T00:00:00Z', 2)])
    expect(counted.takes.map((t) => t.id)).toEqual(['t2', 't1-sent-late'])
    const [dated] = groupVideos([v('t9', 'a', '2026-12-20T00:00:00Z', 9), v('later', 'a', '2026-12-21T00:00:00Z')])
    expect(dated.takes.map((t) => t.id)).toEqual(['later', 't9'])
  })
})

describe('words', () => {
  it('reads a length', () => {
    expect([400, 24400, 60000, 119600].map(lengthText)).toEqual(['0:01', '0:24', '1:00', '2:00'])
    expect([1000, 24400, 60000, 65000].map(lengthWords)).toEqual(['1 second', '24 seconds', '1 minute', '1 minute 5 seconds'])
  })

  it('names the download after the title, without characters a file name cannot hold', () => {
    expect(downloadUrl({ title: 'Cheezu: 24/7 "live"' }, 'https://files.test/x?token=t')).toBe('https://files.test/x?token=t&download=Cheezu%2024%207%20live.mp4')
    expect(downloadUrl({ title: '///' }, 'https://files.test/x')).toBe('https://files.test/x?download=app-video.mp4')
  })
})
