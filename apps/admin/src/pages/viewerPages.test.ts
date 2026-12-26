/**
 * FILE: apps/admin/src/pages/viewerPages.test.ts
 * PURPOSE: No page that can change something is forgotten in viewerButtons.test.tsx, which opens a page
 *          as a viewer and finds no control the server would refuse. Reads App.tsx and each page's
 *          imports: a page that sends a change is walked there, or named here with the reason it is not.
 *          A new page fails until it is walked; a page that is walked fails until it leaves the list,
 *          so NOT_WALKED_YET only gets shorter.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '..')
const read = (file: string) => readFileSync(file, 'utf8')

/** What you do there is about your own account, whatever your role in an app. */
const YOUR_OWN = [
  'AcceptInvitePage',
  'CliAuthPage',
  'DocsBridgePage',
  'FeedbackPage',
  'McpAuthPage',
  'ReporterEmailLinkPage',
  'SlackLinkPage',
  'tester/TesterAppsPage',
  'tester/TesterHomePage',
  'tester/TesterLearnPage',
  'tester/TesterSettingsPage',
  'tester/TesterSubmissionsPage',
  'tester/TesterWalletPage',
]

/** Only the people who run this server open them, whatever their role in an app (OperatorRoute in App.tsx). */
const OPERATORS_ONLY = ['PromptLabPage', 'ProvidersPage']

/** Opened as a viewer in a test of their own, in more states than a line there can hold. */
const IN_ITS_OWN_TEST = ['ReportDetailPage']

/**
 * Not opened there yet; that says nothing about their buttons.
 * Take a page out when it has a line in PAGES. Never add one: walk the new page instead.
 */
const NOT_WALKED_YET: string[] = []

/** Making a new app or organization of your own, which every page offers from its empty state. */
const ON_EVERY_PAGE = ['lib/projectKeys.ts', 'lib/useCreateOrganization.ts', 'lib/useCreateProject.ts']

function importsOf(file: string): string[] {
  const found = read(file).matchAll(/(?:^import (?!type\b)[^;]*?from |^export [^;]*?from |import\()\s*'(\.[^']+)'/gms)
  return [...found].flatMap(([, path]) => {
    const base = resolve(dirname(file), path!)
    return [base, `${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}/index.tsx`].find((f) => /\.tsx?$/.test(f) && existsSync(f)) ?? []
  })
}
const nameOf = (file: string) => relative(SRC, file).replaceAll('\\', '/')
const pageName = (file: string) => nameOf(file).replace(/^pages\//, '').replace(/\.tsx$/, '')
const isPage = (file: string) => /^pages\/.*Page\.tsx$/.test(nameOf(file))

function sendsAChange(page: string): boolean {
  const seen = new Set([page])
  for (const file of seen) {
    if (!ON_EVERY_PAGE.includes(nameOf(file)) && /method: ?'(POST|PUT|PATCH|DELETE)'/.test(read(file))) return true
    for (const next of importsOf(file)) seen.add(next)
  }
  return false
}

describe('pages that can change something', () => {
  const pages = [...new Set(importsOf(resolve(SRC, 'App.tsx')).filter(isPage))]
  const walked = importsOf(resolve(__dirname, 'viewerButtons.test.tsx')).filter(isPage).map(pageName)

  it('finds the pages of the console and those that send a change', () => {
    expect(pages.length).toBeGreaterThan(50)
    expect(pages.filter(sendsAChange).map(pageName)).toEqual(expect.arrayContaining(['SettingsPage', 'ReportsPage', 'ApprovalsPage']))
  })
  it('are opened as a viewer, or named here with the reason', () => {
    const missing = pages.filter(sendsAChange).map(pageName).filter((name) => ![...walked, ...YOUR_OWN, ...OPERATORS_ONLY, ...IN_ITS_OWN_TEST].includes(name))
    expect(missing.sort()).toEqual([...NOT_WALKED_YET].sort())
  })
  it('names no page that is gone or walked', () => {
    const names = pages.map(pageName)
    expect([...YOUR_OWN, ...OPERATORS_ONLY, ...IN_ITS_OWN_TEST].filter((name) => !names.includes(name) || walked.includes(name))).toEqual([])
    for (const name of IN_ITS_OWN_TEST) expect(read(resolve(__dirname, `${name}.viewer.test.tsx`)), name).toContain(`from './${name}'`)
  })
  it('opens the operator pages to operators alone', () => {
    const routes = read(resolve(SRC, 'App.tsx'))
    for (const name of OPERATORS_ONLY) expect(routes.match(new RegExp(`<${name} />`, 'g'))?.length, name).toBe(routes.match(new RegExp(`<OperatorRoute><${name} /></OperatorRoute>`, 'g'))?.length)
  })
})
