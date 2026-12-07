/**
 * FILE: packages/ux/src/png-dhash.test.ts
 * PURPOSE: The server's picture hash of a stored PNG matches the capture's dHash.
 */
import { describe, expect, it } from 'vitest'
import { dHash } from './image.js'
import { HOME_SCREEN_PNG } from '../../server/src/__tests__/home-screen-png.ts'
import { dHashPng, PHONE_BAR_SHARE } from '../../server/supabase/functions/_shared/png-dhash.ts'

const bytes = Buffer.from(HOME_SCREEN_PNG)

describe('a stored screenshot hashes like the capture', () => {
  it('matches with the whole picture and with the phone bars left out', async () => {
    expect(await dHashPng(bytes, 0)).toBe(dHash(bytes, 0))
    expect(await dHashPng(bytes, PHONE_BAR_SHARE)).toBe(dHash(bytes, PHONE_BAR_SHARE))
  })
})
