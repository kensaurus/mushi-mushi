// SPDX-License-Identifier: MIT
/** What lies in a captures folder is uploaded, so a link must not bring in another file of this computer (issue 1660). */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readCaptures } from './scorecard.js'
import { readScreens } from './upload.js'

let dir: string
let outside: string
const facts = JSON.stringify({ key: '/home', path: '/home', label: 'Home' })
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ux-links-'))
  outside = mkdtempSync(join(tmpdir(), 'ux-outside-'))
  mkdirSync(join(dir, 'pages', 'home'), { recursive: true })
  writeFileSync(join(dir, 'pages', 'home', 'facts.json'), facts)
  writeFileSync(join(outside, 'facts.json'), JSON.stringify({ key: '/x', path: '/x', token: 'not yours' }))
})
afterEach(() => [dir, outside].forEach((d) => rmSync(d, { recursive: true, force: true })))

it('refuses a screen folder that is a link to another place, for upload and for scoring', () => {
  symlinkSync(outside, join(dir, 'pages', 'other'), 'junction')
  expect(() => readScreens(dir)).toThrow(/other is a link to a place outside/)
  expect(() => readCaptures(dir)).toThrow(/other is a link to a place outside/)
})

it.skipIf(process.platform === 'win32')('refuses single files that are links: facts.json and build.json', () => {
  symlinkSync(join(outside, 'facts.json'), join(dir, 'build.json'))
  expect(() => readCaptures(dir)).toThrow(/build\.json is a link to a place outside/)
  rmSync(join(dir, 'build.json'))
  rmSync(join(dir, 'pages', 'home', 'facts.json'))
  symlinkSync(join(outside, 'facts.json'), join(dir, 'pages', 'home', 'facts.json'))
  expect(() => readCaptures(dir)).toThrow(/facts\.json is a link to a place outside/)
})

it('takes a link that stays inside the folder', () => {
  symlinkSync(join(dir, 'pages', 'home'), join(dir, 'pages', 'start'), 'junction')
  expect(readCaptures(dir)).toHaveLength(2)
})
