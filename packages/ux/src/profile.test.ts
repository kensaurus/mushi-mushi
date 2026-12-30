// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cachedProfile, loginProfile, parseChannel, profileDirFor, signedInProfile } from './profile.js'

describe('cachedProfile', () => {
  it('opens a cached profile with the installed Chrome by default, expanding ~', () => {
    expect(cachedProfile({ profileDir: '~/.playwright-cli-profiles/app' }, '/home/k')).toEqual({
      profileDir: resolve('/home/k/.playwright-cli-profiles/app'),
      channel: 'chrome',
    })
  })

  it('honours --channel chromium and needs a directory to do anything', () => {
    expect(cachedProfile({ profileDir: '/p/app', channel: 'chromium' }, '/home/k')).toEqual({ profileDir: resolve('/p/app'), channel: 'chromium' })
    expect(cachedProfile({ profileDir: '~\\.playwright-cli-profiles\\app' }, '/home/k')?.profileDir).not.toContain('~')
    expect(cachedProfile({}, '/home/k')).toBeNull()
    expect(cachedProfile({ profileDir: '   ' }, '/home/k')).toBeNull()
  })

  it('accepts only chrome or chromium as a channel', () => {
    expect(parseChannel('chrome')).toBe('chrome')
    expect(() => parseChannel('firefox')).toThrow('chrome or chromium')
  })
})

describe('the sign-in `login` saved', () => {
  let home: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'mushi-ux-profile-'))
    vi.stubEnv('LOCALAPPDATA', home)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('is used for every page of its address, and only there', () => {
    expect(signedInProfile('http://localhost:3000/admin', {})).toBeNull()
    mkdirSync(profileDirFor('http://localhost:3000'), { recursive: true })
    expect(signedInProfile('http://localhost:3000/admin', {})).toEqual({ profileDir: profileDirFor('http://localhost:3000'), channel: 'chromium', saved: true })
    expect(signedInProfile('http://localhost:4000', {})).toBeNull()
    expect(signedInProfile('http://localhost:3000/admin', { profile: false })).toBeNull()
  })

  it('refuses a --profile-dir that is not there instead of making an empty one', () => {
    expect(() => signedInProfile('http://localhost:3000/x', { profileDir: join(home, 'my app') })).toThrow('mushi-ux login --url http://localhost:3000')
    mkdirSync(join(home, 'my app'))
    expect(signedInProfile('http://localhost:3000/x', { profileDir: join(home, 'my app') })).toMatchObject({ channel: 'chrome', saved: false })
  })

  it('names the login command when --login-url has no saved sign-in', () => {
    expect(() => loginProfile('http://localhost:3000')).toThrow('mushi-ux login --url http://localhost:3000')
  })
})
