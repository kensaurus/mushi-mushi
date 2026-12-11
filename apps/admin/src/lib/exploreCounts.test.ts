import { describe, expect, it } from 'vitest'
import { codeFilesCount, layerTileText } from './exploreCounts'

describe('layerTileText', () => {
  it('says "Not checked" before anything is indexed, never 0', () => {
    expect(layerTileText(0, 0, 'API routes')).toEqual({ value: 'Not checked', detail: 'Index the repo first', hasCount: false })
  })

  it('says it looked and found none once files are indexed', () => {
    expect(layerTileText(0, 52, 'API routes')).toEqual({ value: 'None found', detail: 'in 52 indexed files', hasCount: false })
    expect(layerTileText(null, 1, 'API routes').detail).toBe('in 1 indexed file')
  })

  it('shows the count with its detail when there is one', () => {
    expect(layerTileText(7, 52, 'API routes')).toEqual({ value: 7, detail: 'API routes', hasCount: true })
  })
})

describe('review r8 #8: the Files tile counts what the banner counts', () => {
  it('shows the swept code files, not the whole-file rows', () => {
    // The walk: banner "Partly indexed: 5,000 of 6,577 code files" above "Files 1141 Indexed file rows".
    expect(codeFilesCount({ indexedFiles: 1141, codeFilesIndexed: 5000 })).toEqual({ value: 5000, detail: 'Code files indexed', measured: true })
  })

  it('falls back to the rows, named as rows, before a sweep measured the files', () => {
    expect(codeFilesCount({ indexedFiles: 1141, codeFilesIndexed: null })).toEqual({ value: 1141, detail: 'Indexed file rows', measured: false })
    expect(codeFilesCount({ indexedFiles: 3 })).toEqual({ value: 3, detail: 'Indexed file rows', measured: false })
  })
})

describe('review r8 follow-up: the layer tiles say which files they classify', () => {
  it('names the whole-file rows when the Files tile counts the swept files', () => {
    // The walk: "Files 5000" beside "UI layer 12", which was 12 of the 1,141 files stored whole.
    expect(layerTileText(12, 1141, 'Components, pages, screens', { codeFiles: 5000 })).toEqual({ value: 12, detail: 'Components, pages, screens, of the 1,141 files indexed whole', hasCount: true })
    expect(layerTileText(0, 1141, 'API routes', { codeFiles: 5000 }).detail).toBe('in the 1,141 files indexed whole')
    // Same set on both tiles: no extra words.
    expect(layerTileText(7, 52, 'API routes', { codeFiles: 52 })).toEqual({ value: 7, detail: 'API routes', hasCount: true })
  })
})
