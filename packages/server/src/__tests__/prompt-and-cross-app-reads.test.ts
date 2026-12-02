/**
 * FILE: prompt-and-cross-app-reads.test.ts
 * PURPOSE: Two read paths serve only what their callers need
 *          (migration 20261202260000):
 *          - Prompt text reaches the console only through Prompt Lab, and
 *            only for a caller with at least one project; a default
 *            prompt's text is sent only for stages that can be cloned. The
 *            prompt_versions table answers no client role directly.
 *          - The cross-app reports RPC returns a tester's own reports without
 *            another project's API-key data (app_domain / last_seen_origin).
 *          The SQL behaviour itself is pinned by
 *          supabase/tests/prompt_and_cross_app_reads.test.sql.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  CUSTOMIZABLE_PROMPT_STAGES,
  promptLabVisibilityFilter,
  withholdBuiltInTemplate,
} from '../../supabase/functions/_shared/prompt-stages.ts'

const SUPABASE = resolve(__dirname, '../../supabase')
const MIGRATIONS = join(SUPABASE, 'migrations')
const PROMPT_LAB = join(SUPABASE, 'functions/api/routes/prompt-lab.ts')
const CLOSING_MIGRATION = '20261202260000'

const migrations = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort()
const read = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8')

describe('promptLabVisibilityFilter', () => {
  it('lists nothing for a caller with no project', () => {
    expect(promptLabVisibilityFilter([])).toBeNull()
  })

  it('lists the defaults plus the caller’s own projects', () => {
    expect(promptLabVisibilityFilter(['a', 'b'])).toBe('project_id.is.null,project_id.in.(a,b)')
  })
})

describe('withholdBuiltInTemplate', () => {
  const row = (project_id: string | null, stage: string) => ({
    id: `${stage}-${project_id ?? 'default'}`,
    project_id,
    stage,
    prompt_template: 'TEMPLATE TEXT',
  })

  it('keeps a default prompt’s text when the stage can be cloned', () => {
    for (const stage of CUSTOMIZABLE_PROMPT_STAGES) {
      expect(withholdBuiltInTemplate(row(null, stage)).prompt_template).toBe('TEMPLATE TEXT')
    }
  })

  it('drops a default prompt’s text when the stage is built-in', () => {
    for (const stage of ['modernizer', 'prompt_tune', 'some_future_stage']) {
      const out = withholdBuiltInTemplate(row(null, stage))
      expect(out.prompt_template).toBe('')
      expect(out.id).toBe(`${stage}-default`)
    }
  })

  it('keeps the text of the caller’s own project rows', () => {
    expect(withholdBuiltInTemplate(row('p1', 'modernizer')).prompt_template).toBe('TEMPLATE TEXT')
  })
})

describe('Prompt Lab GET', () => {
  const src = readFileSync(PROMPT_LAB, 'utf8')
  const handler = src.slice(src.indexOf("app.get('/v1/admin/prompt-lab'"))
  const end = handler.indexOf('\n  });')
  const body = end === -1 ? handler : handler.slice(0, end)

  it('scopes prompt rows through promptLabVisibilityFilter', () => {
    expect(body).toContain('promptLabVisibilityFilter(projectIds)')
    // The old fallback listed every default prompt to a caller with no project.
    expect(body).not.toMatch(/\.is\('project_id',\s*null\)/)
  })

  it('passes every returned prompt row through withholdBuiltInTemplate', () => {
    expect(body).toMatch(/\.\.\.withholdBuiltInTemplate\(p\)/)
    expect(body).not.toMatch(/return \{\s*\.\.\.p,/)
  })
})

describe('prompt_versions client access', () => {
  it('a migration closes the table to anon and authenticated', () => {
    const closing = migrations.find((f) => f.startsWith(CLOSING_MIGRATION))
    expect(closing, `missing migration ${CLOSING_MIGRATION}`).toBeTruthy()
    const sql = read(closing!).toLowerCase()
    expect(sql).toMatch(/drop policy if exists "owner_select_prompt_versions" on public\.prompt_versions/)
    expect(sql).toMatch(/revoke all on table public\.prompt_versions from anon, authenticated/)
  })

  it('no later migration reopens it', () => {
    const later = migrations.filter((f) => f > `${CLOSING_MIGRATION}_`)
    const reopening = later.filter((f) => {
      const sql = read(f).toLowerCase()
      const grants = /grant\s+[^;]*\bon\s+(table\s+)?(public\.)?prompt_versions\b[^;]*\bto\s+[^;]*\b(anon|authenticated|public)\b/.test(sql)
      const policies = /create\s+policy[^;]*\bon\s+(public\.)?prompt_versions\b[^;]*\bto\s+[^;]*\b(anon|authenticated|public)\b/.test(sql)
      return grants || policies
    })
    expect(reopening).toEqual([])
  })
})

describe('mushi_get_my_cross_app_reports', () => {
  const latest = [...migrations]
    .reverse()
    .find((f) => /function\s+public\.mushi_get_my_cross_app_reports\s*\(/i.test(read(f)))

  it('latest definition returns no other project’s API-key data', () => {
    expect(latest).toBeTruthy()
    const sql = read(latest!)
    const fn = sql.slice(sql.search(/function\s+public\.mushi_get_my_cross_app_reports/i))
    expect(fn).not.toMatch(/app_domain\s*$|as\s+app_domain/im)
    expect(fn).not.toMatch(/last_seen_origin\s*as|select\s+k\.last_seen_origin/i)
    expect(fn).not.toMatch(/project_api_keys/i)
  })

  it('latest definition references no column project_api_keys lacks', () => {
    const fn = read(latest!)
    expect(fn).not.toMatch(/\bk\.revoked\b(?!_at)/)
  })
})
