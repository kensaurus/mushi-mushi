/**
 * FILE: packages/server/src/__tests__/upload-review-drive.test.ts
 * PURPOSE: A folder of screenshots is reviewed on the server. The caller can
 *          return before the review finishes, and every waiting screen is
 *          still scored.
 */
import { describe, expect, it } from 'vitest'

import { handoffUploadReview, type UploadReviewPage } from '../../supabase/functions/_shared/upload-review-drive.ts'

const page = (key: string, scored = false): UploadReviewPage => ({ key, label: key, facts: { key }, shots: [`${key}.png`], scored })

describe('a folder review on the server', () => {
  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('keeps scoring every screen after the caller has stopped waiting', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const scored: string[] = []
    let closed = false
    const background: Array<Promise<unknown>> = []
    const pages = [page('/a'), page('/b')]
    const handed = handoffUploadReview(
      {
        load: async () => pages.map((p) => ({ ...p, scored: scored.includes(p.key) })),
        score: async (p) => {
          scored.push(p.key)
          await gate
          return { ok: true }
        },
        group: async () => ({ ok: true, causes: [] }),
        close: async () => {
          closed = true
          return true
        },
        save: async () => {},
      },
      (p) => {
        background.push(p)
      },
    )
    expect(handed.inline).toBeNull()
    await viWait(() => scored.length === 2)
    expect(closed).toBe(false)
    release()
    await Promise.all(background)
    expect(scored).toEqual(['/a', '/b'])
    expect(closed).toBe(true)
  })
})

async function viWait(ready: () => boolean) {
  const start = Date.now()
  while (!ready()) {
    if (Date.now() - start > 2000) throw new Error('the review did not start')
    await new Promise((r) => setTimeout(r, 10))
  }
}
