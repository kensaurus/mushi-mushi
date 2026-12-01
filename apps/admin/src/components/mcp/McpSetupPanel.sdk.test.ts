/**
 * Re-check 2026-12-01 (R21): Editor agents › Setup carried a second copy of
 * the SDK install snippet (npm/yarn/pnpm and an init block). The report
 * button is Set up's job; this tab links there instead.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const panel = readFileSync(resolve(__dirname, 'McpSetupPanel.tsx'), 'utf8')

describe('Editor agents › Setup', () => {
  it('carries no SDK install snippet', () => {
    expect(panel).not.toContain('mcp-sdk-install')
    expect(panel).not.toMatch(/buildSdk(Install|Init)Snippet/)
    expect(panel).not.toContain('Copy install command')
  })

  it('links to Set up for the report button', () => {
    expect(panel).toContain('data-testid="mcp-sdk-pointer"')
    expect(panel).toContain('/onboarding?tab=sdk')
  })
})
