/**
 * Realtime listens to one app's rows (P1.10, 2026-12-06; prod runs on Small compute). The
 * Activity drawer and the Fixes views (Queue, Attempts, Pull requests) subscribed to
 * fix_attempts / fix_events / fix_dispatch_jobs across every project, so each open console woke
 * on every project's fix. Each of these calls passes `projectId` (useRealtimeReload adds
 * `project_id=eq.<id>`). Spend no longer subscribes to llm_invocations at all: it reloads on
 * focus.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')
const SCOPED = [
  'components/ActivityDrawer.tsx',
  'pages/FixesQueuePage.tsx',
  'pages/FixesPage.tsx',
  'pages/RepoPage.tsx',
  'pages/OnboardingPage.tsx',
]

/** Every useRealtimeReload( … ) call, arguments included (balanced parentheses). */
function calls(source: string): string[] {
  const out: string[] = []
  for (let i = source.indexOf('useRealtimeReload('); i >= 0; i = source.indexOf('useRealtimeReload(', i + 1)) {
    let depth = 0
    for (let j = i + 'useRealtimeReload'.length; j < source.length; j++) {
      if (source[j] === '(') depth++
      else if (source[j] === ')' && --depth === 0) {
        out.push(source.slice(i, j + 1))
        break
      }
    }
  }
  return out.filter((c) => !c.startsWith('useRealtimeReload(tables'))
}

describe('realtime is scoped to the open app (P1.10)', () => {
  it.each(SCOPED)('%s passes projectId to every subscription', (file) => {
    const found = calls(readFileSync(join(SRC, file), 'utf8'))
    expect(found.length).toBeGreaterThan(0)
    for (const c of found) expect(c).toMatch(/projectId[,:\s}]/)
  })

  it('Spend does not subscribe to every model call', () => {
    const cost = readFileSync(join(SRC, 'pages/CostPage.tsx'), 'utf8')
    expect(cost).not.toMatch(/useRealtimeReload\(\s*\[\s*'llm_invocations'/)
  })
})
