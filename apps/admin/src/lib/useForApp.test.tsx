/**
 * @vitest-environment jsdom
 *
 * A key shown once stays with the app it was made for: switching apps must not
 * put app B's name and id around app A's key.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { useForApp } from './useForApp'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('reads null while another app is active, and comes back with its own', () => {
  let shown: string | null = null
  let set: (v: string | null, madeFor?: string | null) => void = () => {}
  const Probe = ({ app }: { app: string }) => {
    ;[shown, set] = useForApp<string>(app)
    return null
  }
  const root = createRoot(document.createElement('div'))
  const open = (app: string) => act(() => root.render(createElement(Probe, { app })))
  open('a')
  act(() => set('key-of-a'))
  expect(shown).toBe('key-of-a')
  open('b')
  expect(shown).toBeNull()
  open('a')
  expect(shown).toBe('key-of-a')
  // The answer for app A lands after the person has moved on to app B.
  open('b')
  act(() => set('late-key-of-a', 'a'))
  expect(shown).toBeNull()
  act(() => set(null))
  open('a')
  expect(shown).toBeNull()
  act(() => root.unmount())
})

it.each([
  ['pages/McpPage.tsx', /useForApp<\{ key: string; scopes: string\[\] \}>\(activeProjectId\)/],
  ['components/ClientConnectButton.tsx', /useForApp<McpBuildResult>/],
  ['components/rewards/tabs/SettingsTab.tsx', /useForApp<RevealedWebhookSecret>/],
  ['pages/OnboardingPage.tsx', /madeKey\?\.madeFor === project\.project_id/],
  ['pages/ConnectPage.tsx', /<SdkInstallCard key=\{project\.id\}/],
])('%s keeps its key with its app', (rel, rule) => {
  expect(readFileSync(resolve(__dirname, '..', rel), 'utf8')).toMatch(rule)
})
