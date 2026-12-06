/**
 * "What Mushi Mushi does in your repo" (concepts/what-mushi-does-in-your-repo.mdx)
 * states the defaults and brakes that decide what an agent may do in a user's
 * repository. Each number and default on that page is read here from the
 * server code that enforces it, so the public page cannot promise something
 * the product no longer does.
 *
 * Why: developers decide whether to connect a repository from this page
 * (GitHub publishes the same kind of page for its coding agent). A stale
 * "Diagnose only by default" or a wrong brake number would be a broken
 * promise about their code.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SHARED = join(ROOT, 'packages', 'server', 'supabase', 'functions', '_shared')
const PAGE = readFileSync(join(ROOT, 'apps', 'docs', 'content', 'concepts', 'what-mushi-does-in-your-repo.mdx'), 'utf8')

function read(...parts: string[]): string {
  return readFileSync(join(...parts), 'utf8')
}

/** The numeric value of `export const NAME = <n>` in a server file. */
function constNumber(source: string, name: string): number {
  const m = new RegExp(`export const ${name}\\s*=\\s*(\\d+)`).exec(source)
  if (!m) throw new Error(`${name} not found`)
  return Number(m[1])
}

describe('what Mushi Mushi does in your repo', () => {
  it('says new apps start on Diagnose only, as the server defaults them', () => {
    const mode = read(SHARED, 'autofix-mode.ts')
    expect(mode).toMatch(/export const NEW_PROJECT_AUTOFIX_MODE: AutofixMode = 'diagnose_only'/)
    expect(PAGE).toMatch(/\| Fixes \| \*\*Diagnose only\*\* \|/)
  })

  it('says Decide for me is off by default, as the column defaults it', () => {
    const migration = read(ROOT, 'packages', 'server', 'supabase', 'migrations', '20261030160000_auto_decide.sql')
    expect(migration).toMatch(/auto_decide_enabled boolean not null default false/)
    expect(PAGE).toMatch(/\| Decide for me \| \*\*Off\*\* \|/)
  })

  it('names the open-fix cap the brake uses', () => {
    const cap = constNumber(read(SHARED, 'autofix-brakes.ts'), 'DEFAULT_AUTOFIX_MAX_OPEN_PRS')
    expect(PAGE).toContain(`**${cap}** of its fix pull requests are open`)
  })

  it('names the red-branch rule the brake uses', () => {
    const brakes = read(SHARED, 'autofix-brakes.ts')
    const failures = constNumber(brakes, 'BASE_RED_MIN_FAILURES')
    const window = constNumber(brakes, 'BASE_RED_WINDOW')
    const days = constNumber(brakes, 'BASE_RED_MAX_AGE_DAYS')
    expect(PAGE).toContain(`**${failures}** of the last **${window}** runs`)
    expect(PAGE).toContain(`within the last **${days}** days`)
  })

  it('says fixes open as draft pull requests, as the GitHub call does', () => {
    expect(read(SHARED, 'github-pr.ts')).toMatch(/draft: true/)
    expect(PAGE).toContain('opens as a **draft** pull request')
  })

  it('is the page the console links from the Fixes setting', () => {
    const panel = read(ROOT, 'apps', 'admin', 'src', 'components', 'settings', 'AutofixModePanel.tsx')
    expect(panel).toContain("'/concepts/what-mushi-does-in-your-repo'")
  })

  it('uses the console labels the settings panel shows', () => {
    const labels = read(ROOT, 'apps', 'admin', 'src', 'components', 'settings', 'autofixMode.ts')
    for (const label of ['Diagnose only', 'Draft a fix when I ask', 'Draft fixes for confident diagnoses']) {
      expect(labels).toContain(`'${label}'`)
      expect(PAGE).toContain(label)
    }
  })
})
