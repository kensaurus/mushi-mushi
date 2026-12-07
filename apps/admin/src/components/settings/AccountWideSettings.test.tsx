/**
 * @vitest-environment jsdom
 *
 * Live walk 2026-12-01: Settings › General for one app held whole-account
 * tools (the console help index, the team Slack bot) among the app's own
 * settings. They now sit under one "For every app" label.
 */

import { act, createElement } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ent = vi.hoisted(() => ({ isSuperAdmin: false }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ent }))
vi.mock('../ops/SlackBotCard', () => ({ SlackBotCard: ({ id }: { id?: string }) => createElement('p', { id }, 'slack-bot-card') }))
vi.mock('./LifecycleEmailsToggle', () => ({ LifecycleEmailsToggle: () => createElement('p', null, 'onboarding-emails') }))
vi.mock('./CloseAccountCard', () => ({ CloseAccountCard: ({ id }: { id?: string }) => createElement('p', { id }, 'close-account-card') }))
vi.mock('../security/TwoStepSignInCard', () => ({ TwoStepSignInCard: ({ id }: { id?: string }) => createElement('p', { id }, 'two-step-card') }))

import { ACCOUNT_WIDE_HEADING, AccountWideSettings } from './AccountWideSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  ent.isSuperAdmin = false
})

describe('AccountWideSettings', () => {
  it('groups the account-wide tools under "For every app"', () => {
    act(() => root.render(createElement(AccountWideSettings)))
    expect(host.querySelector('h2')?.textContent).toBe(ACCOUNT_WIDE_HEADING)
    expect(host.textContent).toContain('not only the app you have open')
    expect(host.textContent).toContain('onboarding-emails')
    expect(host.textContent).toContain('slack-bot-card')
    // ADR 0093: your own two-step sign-in lives with the account-wide tools.
    expect(host.querySelector('#two-step-sign-in')?.textContent).toBe('two-step-card')
  })

  // Re-check 2026-12-01 (U13): the help index serves every workspace, so it left one app's Settings.
  it('no longer holds the console help index, even for Mushi staff', () => {
    ent.isSuperAdmin = true
    act(() => root.render(createElement(AccountWideSettings)))
    expect(host.textContent).not.toMatch(/help index/i)
    const src = readFileSync(resolve(__dirname, 'AccountWideSettings.tsx'), 'utf8')
    expect(src).not.toContain('<ConsoleHelp')
    const health = readFileSync(resolve(__dirname, '../../pages/HealthPage.tsx'), 'utf8')
    expect(health).toContain('<ConsoleHelpIndex />')
  })

  it('the app-level General panel no longer holds account-wide tools', () => {
    const general = readFileSync(resolve(__dirname, 'GeneralPanel.tsx'), 'utf8')
    expect(general).not.toContain('<ConsoleHelpPanel')
    expect(general).not.toContain('<LifecycleEmailsToggle')
  })

  it('hides the Slack bot function addresses behind Developer details', () => {
    const card = readFileSync(resolve(__dirname, '../ops/SlackBotCard.tsx'), 'utf8')
    expect(card).toMatch(/<details[^>]*data-testid="ops-slack-developer-details"/)
    expect(card).toContain('Developer details')
  })
})
