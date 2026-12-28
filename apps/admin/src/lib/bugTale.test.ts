import { describe, expect, it } from 'vitest'
import { bugTale } from './bugTale'

describe('bugTale', () => {
  it('reads the three parts and leaves out what is not there', () => {
    expect(bugTale({ stage1_classification: { action: ' They pressed\n Pay. ', expected: 'It pays.', actual: 'Nothing.' } })).toEqual({ tried: 'They pressed Pay.', should: 'It pays.', got: 'Nothing.' })
    expect(bugTale({ stage1_classification: { actual: 'บันทึกไม่ได้', expected: '', action: 7 } })).toEqual({ tried: null, should: null, got: 'บันทึกไม่ได้' })
  })

  it('is null without a first read, or with an empty one', () => {
    for (const stage1_classification of [undefined, null, 'broken', {}, { action: ' ' }]) expect(bugTale({ stage1_classification })).toBeNull()
  })

  it('keeps a very long part whole: the place it stands in cuts it', () => {
    expect(bugTale({ stage1_classification: { actual: 'a'.repeat(718) } })!.got).toHaveLength(718)
  })
})
