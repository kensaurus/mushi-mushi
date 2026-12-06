import { describe, expect, it } from 'vitest'
import { POSTURE_ROW_BUDGET, POSTURE_PRIORITY } from '../components/PagePosture'

describe('PagePosture', () => {
  it('caps the posture at two rows', () => {
    expect(POSTURE_ROW_BUDGET).toBe(2)
  })

  it('orders posture priorities for stable slot sorting', () => {
    expect(POSTURE_PRIORITY.status).toBeLessThan(POSTURE_PRIORITY.recommended)
    expect(POSTURE_PRIORITY.recommended).toBeLessThan(POSTURE_PRIORITY.heroOrSnapshot)
    expect(POSTURE_PRIORITY.heroOrSnapshot).toBeLessThan(POSTURE_PRIORITY.guide)
  })
})
