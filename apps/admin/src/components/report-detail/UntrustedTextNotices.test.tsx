// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kenji Sakuramoto

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { showHiddenCharacters, UntrustedTextNotices } from './UntrustedTextNotices'

const page = readFileSync(resolve(import.meta.dirname, '../../pages/ReportDetailPage.tsx'), 'utf8')

describe('warnings about a report text written for an AI', () => {
  it('links each place to the row that shows the original text, and that row exists', () => {
    const html = renderToStaticMarkup(<UntrustedTextNotices report={{ ai_addressed_text: { places: ['description', 'page address', 'console', 'network'], hidden: true }, risky_command_text: null, agent_file_text: { places: ['steps before the bug'] } }} />)
    const anchors = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
    expect(anchors).toEqual(['report-user-report', 'report-console-logs', 'report-network'])
    for (const id of anchors) expect(page).toContain(`id="${id}"`)
    expect(html).toContain('(partly hidden)')
    expect(html).not.toContain('Risky command')
    expect(html).toContain('Asks for a file that steers coding agents')
  })

  it('says nothing about a report without such text', () => {
    expect(renderToStaticMarkup(<UntrustedTextNotices report={{ ai_addressed_text: null, risky_command_text: null, agent_file_text: null }} />)).toBe('')
  })

  it('stands above the bar with the button that copies the fix prompt', () => {
    expect(page.indexOf('<UntrustedTextNotices')).toBeGreaterThan(0)
    expect(page.indexOf('<UntrustedTextNotices')).toBeLessThan(page.indexOf('<BugStateBar'))
  })

  it('writes out characters nobody sees, and leaves ordinary text alone', () => {
    expect(showHiddenCharacters('Pay\u200B now \u202Eabc')).toBe('Pay[U+200B] now [U+202E]abc')
    expect(showHiddenCharacters([...'obey'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join(''))).toBe('obey')
    expect(showHiddenCharacters('支払いが 500 になる。\nTry again 🙂')).toBe('支払いが 500 になる。\nTry again 🙂')
  })
})
