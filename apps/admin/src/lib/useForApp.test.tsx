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
  ['pages/ConnectPage.tsx', /<SdkInstallCard key=\{project\.id\}/],
])('%s keeps its key with its app', (rel, rule) => {
  expect(readFileSync(resolve(__dirname, '..', rel), 'utf8')).toMatch(rule)
})

// Set up keeps the key, the test report and their errors in one list by app. OnboardingPage.cliTabs.test.tsx
// shows it with two apps; this holds every place that reads or writes the list, also one added later.
it('pages/OnboardingPage.tsx keeps its key with its app', () => {
  const page = readFileSync(resolve(__dirname, '..', 'pages/OnboardingPage.tsx'), 'utf8')
  const all = (rule: RegExp) => [...page.matchAll(rule)].map((m) => m[1])
  // Read under the open app's id, and nowhere without one.
  expect(all(/\bworkByApp\b(?!, set)(.{0,20})/g)).toEqual([expect.stringMatching(/^\[project\.project_id\]/)])
  // Written in one place, under the id it is given.
  expect(all(/\bsetWorkByApp\((.{0,60})/g)).toEqual([expect.stringMatching(/^\(all\) => \(\{ \.\.\.all, \[projectId\]: \{/)])
  // The id is the app the work was started for, taken before the server answers.
  expect(new Set(all(/\bnoteWork\(([^,)]*)/g))).toEqual(new Set(['madeFor', 'sentFor']))
  expect(page).toMatch(/const madeFor = project\.project_id\n/)
  expect(page).toMatch(/const sentFor = project\.project_id\n/)
})
