/**
 * FILE: apps/admin/src/lib/placeName.test.ts
 * PURPOSE: A file is called by its end; every other name stays as it is.
 */

import { describe, expect, it } from 'vitest'
import { placeName } from './placeName'

describe('placeName', () => {
  it('calls a file by its name and keeps its folder', () => {
    expect(placeName('src/features/map/CameraNode.tsx')).toEqual({ short: 'CameraNode.tsx', folder: 'src/features/map' })
  })

  it('keeps the folder with a file name that says nothing alone', () => {
    expect(placeName('src/app/settings/page.tsx')).toEqual({ short: 'settings/page.tsx', folder: 'src/app' })
  })

  it('leaves pages, addresses and written names alone', () => {
    for (const name of ['/', '/settings/team', '/docs/guide/intro.html', 'Save / Cancel / Close.now', 'https://example.com/a/b.html', 'Checkout button', 'App.tsx']) expect(placeName(name)).toEqual({ short: name, folder: null })
  })
})
