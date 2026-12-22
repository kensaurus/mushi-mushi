/**
 * Mushi check false positives found on a release pull request (sieve S-r8-1..5, owner rule: fix
 * false positives before adding checks). Each case pairs the input that fired wrongly with one that
 * must still fire.
 */
import { describe, expect, it } from 'vitest'
import { designRuleHits } from '../../supabase/functions/_shared/quality-gate.ts'
import { factChanges, prRuleHits, type PrCheckFile } from '../../supabase/functions/_shared/pr-check-rules.ts'
import { blastRadiusItem, privilegeChanges } from '../../supabase/functions/_shared/rls-blast-radius.ts'

const file = (filename: string, patch: string[]): PrCheckFile => ({ filename, patch: patch.join('\n'), head: null })
const a11y = (patch: string[]) =>
  designRuleHits([{ filename: 'src/components/Header.tsx', patch: patch.join('\n') }], { bannedPatterns: [] }).filter((h) => h.rule === 'a11y-name-removed')

describe('S-r8-1: screen-reader names', () => {
  it('a control removed whole, and a role-less wrapper with a name, lose no name', () => {
    expect(
      a11y([
        '@@ -10,12 +10,6 @@',
        '   <nav>',
        '-    <div className="flex gap-1" aria-label="Toolbar">',
        '-      <Button onClick={openFeed} aria-label="Activity">',
        '-        <IconBell />',
        '-      </Button>',
        '-      <Button onClick={openKeys} aria-label="Shortcuts">',
        '-        <span aria-hidden>?</span>',
        '-      </Button>',
        '-    </div>',
        '+    <Button onClick={openFeed} aria-label="Activity" aria-expanded={open}>',
        '+      <IconBell />',
        '+    </Button>',
        '   </nav>',
      ]),
    ).toEqual([])
  })

  it('a name taken off a kept icon-only button still holds', () => {
    expect(a11y(['@@ -1,3 +1,3 @@', '-<button onClick={close} aria-label="Close">', '+<button onClick={close}>', '   <IconX />', ' </button>'])).toHaveLength(1)
  })

  it('a button removed whole and added back without its name still holds', () => {
    expect(
      a11y([
        '@@ -1,3 +1,3 @@',
        '-<button onClick={close} aria-label="Close">',
        '-  <IconX />',
        '-</button>',
        '+<button onClick={close}>',
        '+  <IconX />',
        '+</button>',
      ]),
    ).toHaveLength(1)
  })

  it('a generic type on the line is not read as a tag', () => {
    expect(a11y(['@@ -1,2 +1,2 @@', ' const [x, setX] = useState<string>("")', '-<button aria-label="Save" onClick={save}>', '+<button onClick={save}>', '   <IconSave />'])).toHaveLength(1)
  })
})

describe('S-r8-2: SQL words in a pattern', () => {
  const ddl = (lines: string[]) =>
    prRuleHits([file('src/lib/sql-rules.ts', ['@@ -0,0 +1,' + lines.length + ' @@', ...lines.map((l) => `+${l}`)])]).hits.filter((h) => h.rule === 'cross-app-ddl')

  it('a string handed to RegExp reads SQL, it does not run it', () => {
    expect(ddl(['const dropped = new RegExp(`^drop table (?:if exists )?(${QUALIFIED})`).exec(sql)'])).toEqual([])
    expect(ddl(['const dropped = new RegExp(', "  '^drop table (?:if exists )?([a-z_]+)',", ').exec(sql)'])).toEqual([])
  })

  it('a string sent to the database still holds', () => {
    expect(ddl(["await db.query('drop table old_things')"])).toHaveLength(1)
  })
})

describe('S-r8-3: content facts in code', () => {
  const facts = (filename: string, patch: string[]) => factChanges([file(filename, patch)])

  it('class names and a multi-line JSX comment are not facts', () => {
    expect(
      facts('src/components/Launcher.tsx', [
        '@@ -48,1 +48,1 @@',
        "-  'relative inline-flex h-8 w-8 min-[1400px]:w-auto min-[1400px]:px-2 rounded-sm',",
        "+  'relative inline-flex shrink-0 h-8 w-8 rounded-sm',",
      ]),
    ).toEqual([])
    expect(
      facts('src/components/Layout.tsx', [
        '@@ -1125,2 +1125,1 @@',
        '-      {/* Help sits under the content: the action',
        '-          first, the explanation second (audit 2026-10-20). */}',
        '+      {/* No help under the content. */}',
      ]),
    ).toEqual([])
  })

  it('a changed price, and a number in a copy string, still hold', () => {
    expect(facts('src/components/Plans.tsx', ['@@ -3,1 +3,1 @@', '-      <p>Plans start at $9/month</p>', '+      <p>Plans start at $12/month</p>'])).toHaveLength(1)
    expect(facts('src/components/Tip.tsx', ['@@ -3,1 +3,1 @@', "-const tip = 'Save 8 min a day'", "+const tip = 'Save 5 min a day'"])).toHaveLength(1)
  })
})

describe('S-r8-4: permission changes no existing policy can read', () => {
  const sql = (lines: string[]) => [file('supabase/migrations/20990101000000_x.sql', ['@@ -0,0 +1,' + lines.length + ' @@', ...lines.map((l) => `+${l}`)])]
  const NOW = new Date('2026-12-06T00:00:00Z')

  it('a grant only to the service role, and changes to objects created here, pass without a scan', () => {
    const files = sql([
      'create table public.job_archive (id uuid primary key);',
      'revoke all on table public.job_archive from public, anon, authenticated;',
      'create function public.archive_count() returns int language sql as $$ select 1 $$;',
      'revoke all on function public.archive_count() from public, anon, authenticated;',
      'grant execute on function public.archive_count() to service_role;',
      'grant select on table public.reports to service_role;',
    ])
    expect(privilegeChanges(files)).toEqual([])
    expect(blastRadiusItem(files, null, NOW)).toMatchObject({ status: 'pass', label: 'Policies: nothing an existing policy reads' })
  })

  it('a revoke from signed-in users on an existing table, or a grant to anon, still needs the scan', () => {
    expect(blastRadiusItem(sql(['revoke select (email) on public.profiles from authenticated;']), null, NOW).status).toBe('not_checked')
    expect(blastRadiusItem(sql(['grant select on public.reports to anon;']), null, NOW).status).toBe('not_checked')
    expect(blastRadiusItem(sql(['create or replace function public.is_member(uuid) returns bool language sql as $$ select true $$;']), null, NOW).status).toBe('not_checked')
  })
})

describe('S-r8-5: a scan from before policy references', () => {
  const files = [file('supabase/migrations/20990101000000_x.sql', ['@@ -0,0 +1 @@', '+revoke select (email) on public.profiles from authenticated;'])]
  const NOW = new Date('2026-12-06T06:00:00Z')

  it('says the last scan predates policy references, not that there is no scan', () => {
    const item = blastRadiusItem(files, null, NOW, { scanWithoutRefsAt: '2026-12-05T04:22:02Z' })
    expect(item.status).toBe('not_checked')
    expect(item.detail).toContain('(2026-12-05) was made before Mushi Mushi recorded which tables each policy reads')
    expect(item.detail).not.toContain('no Security scan')
  })

  it('with no scan at all it still says so', () => {
    expect(blastRadiusItem(files, null, NOW).detail).toContain('no Security scan of your database')
    expect(blastRadiusItem(files, null, NOW, { scanWithoutRefsAt: '2026-10-01T00:00:00Z' }).detail).toContain('no Security scan of your database')
  })
})
