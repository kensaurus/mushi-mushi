/**
 * "Nobody owns your agent skills" (a reader's question, 2026-12-29): CODEOWNERS read the way GitHub documents it, and
 * no note while the file or the list of files could not be read. Also the order of the clean-up after a bad skill.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { AI_RULES, skillOwnerFindings } from '../../supabase/functions/_shared/ai-scan/core.ts'

const S = '.claude/skills/deploy/SKILL.md'
const RUN = '.claude/skills/deploy/scripts/run.sh'
const covered = (codeowners: string, paths = [S, RUN]) => skillOwnerFindings(paths, codeowners)?.length === 0

describe('skillOwnerFindings', () => {
  it('a repo with skills and no CODEOWNERS gets one low note that says when an owner helps', () => {
    const [f, ...more] = skillOwnerFindings([S, RUN, 'src/a.ts'], null)!
    expect(more).toEqual([])
    expect(f).toMatchObject({ ruleId: 'skills_no_owner', severity: 'low', file: '.claude/skills/', line: 0 })
    expect(f.message).toBe(`This repo has no CODEOWNERS file, so your agent skills have no owner, for example ${S}. An owner only helps when the branch requires a review from code owners.`)
    expect(AI_RULES.skills_no_owner.fix).toContain('Require review from Code Owners')
  })

  it('no skill, no note: a folder named skills in the app is not one', () => {
    expect(skillOwnerFindings(['src/features/skills/list/SkillCard.tsx', 'AGENTS.md'], null)).toEqual([])
    expect(skillOwnerFindings(['node_modules/a/.claude/skills/x/SKILL.md'], null)).toEqual([])
  })

  it.each([
    '* @me',
    '/.claude/ @me',
    '.claude/ @me',
    '.claude/skills @org/team',
    '/.claude/skills/** me@example.com',
    '**/skills @me #why',
    'skills/ @me',
    '/.claude/skills/*/ @me',
    '.claude/**/deploy/ @me',
  ])('covered by %s', (line) => {
    expect(covered(line)).toBe(true)
  })

  it.each([
    ['only its own files, not the ones below', '.claude/skills/* @me'],
    ['another folder', '/docs/ @me'],
    ['the root only', '/skills/ @me'],
    ['case counts', '/.Claude/ @me'],
    ['some of the files', '*.md @me'],
    ['a comment', '# /.claude/ @me'],
    ['no owner', '/.claude/'],
    ['a pattern GitHub does not read', '/.claude/[s]kills/ @me'],
    ['an owner GitHub does not read', '/.claude/ me'],
    ['a later line without an owner', '* @me\n/.claude/skills/'],
    ['an empty file', ''],
  ])('not covered: %s', (_why, text) => {
    expect(covered(text)).toBe(false)
  })

  it('the last matching line decides, and a line GitHub skips decides nothing', () => {
    expect(covered('/.claude/skills/\n* @me')).toBe(true)
    expect(covered('* @me\n!/.claude/ @you')).toBe(true)
  })

  it('names a file that has no owner', () => {
    expect(skillOwnerFindings([S, RUN], '*.md @me')![0].message).toContain(`some of your agent skills, for example ${RUN}.`)
  })

  it('a pattern full of stars answers at once', () => {
    const started = performance.now()
    covered(`/.claude/${'*a'.repeat(200)}*b @me`, [`.claude/skills/${'a'.repeat(200)}/SKILL.md`])
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('the scan of the connected repo', () => {
  let gh: typeof import('../../supabase/functions/_shared/ai-scan/github.ts')
  let db: () => never
  beforeAll(async () => {
    ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
    gh = await import('../../supabase/functions/_shared/ai-scan/github.ts')
    const { makeFakeDb } = await import('./__stubs__/fake-supabase.ts')
    db = () => makeFakeDb({ reports: [], ai_scan_runs: [], ai_scan_settings: [], project_repos: [] } as never, { autoId: true }) as never
  })

  async function scan(files: Record<string, string | null>, truncated = false) {
    const reads: string[] = []
    const out = await gh.runGithubAiScan(db(), '2000000c-0000-4000-8000-000000000000', 'manual', {
      now: () => new Date('2026-12-29T05:00:00Z'),
      resolveRepo: async () => ({ ok: true, repo: {} as never }),
      getDefaultHead: async () => ({ branch: 'main', sha: 'f'.repeat(40) }),
      listTree: async () => ({ entries: Object.keys(files).map((path) => ({ path, size: 50 })), truncated }),
      readBlobs: async (_r, _s, paths) => { reads.push(...paths); return new Map(paths.map((p) => [p, files[p] ?? null])) },
    })
    if (out.status !== 'done') throw new Error(out.status)
    return { rules: out.summary.findings.map((f) => f.ruleId), complete: out.summary.complete.agent_rules, notes: out.summary.notChecked.join(' '), reads }
  }
  const SKILL = '---\nname: x\ndescription: y\n---\nDo it.'

  it('reads the CODEOWNERS that GitHub uses and lists the note', async () => {
    expect(await scan({ [S]: SKILL })).toMatchObject({ rules: ['skills_no_owner'], complete: true })
    const both = await scan({ [S]: SKILL, '.github/CODEOWNERS': '* @me', CODEOWNERS: '/docs/ @me' })
    expect(both.rules).toEqual([])
    expect(both.reads).not.toContain('CODEOWNERS')
  })

  it('says nothing about owners when CODEOWNERS or the file list could not be read, and says that it does not know', async () => {
    for (const r of [await scan({ [S]: SKILL, CODEOWNERS: null }), await scan({ [S]: SKILL }, true)]) {
      expect(r.rules).toEqual([])
      expect(r.complete).toBe(false)
      expect(r.notes).toContain('Whether your agent skills have a code owner')
    }
  })

  it('does not read CODEOWNERS in a repo without skills', async () => {
    const r = await scan({ 'AGENTS.md': 'Be kind.', CODEOWNERS: '* @me' })
    expect(r.reads).toEqual(['AGENTS.md'])
    expect(r).toMatchObject({ rules: [], complete: true })
  })
})

describe('after a bad skill ran', () => {
  it('sign out everywhere comes first, then new tokens, then the extensions', () => {
    for (const { fix } of [AI_RULES.skill_packed_code, AI_RULES.credential_exfil]) {
      const at = [/sign out everywhere/i, /revoke the tokens and keys|replace every key/i, /wallet extensions/i].map((re) => fix.search(re))
      expect(at.every((n) => n > 0)).toBe(true)
      expect(at).toEqual([...at].sort((a, b) => a - b))
    }
  })

  it('a planted script keeps its own first step: check the computers before anything is revoked', () => {
    const { fix } = AI_RULES.agent_autorun_planted
    expect(fix.indexOf('first check every computer')).toBeLessThan(fix.indexOf('sign out everywhere'))
    expect(fix.indexOf('sign out everywhere')).toBeLessThan(fix.indexOf('revoke the tokens'))
  })
})
