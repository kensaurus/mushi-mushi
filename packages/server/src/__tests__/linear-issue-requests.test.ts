/**
 * The requests Mushi Mushi sends to Linear for a linked issue, as it really
 * sends them, checked against Linear's published schema (the excerpt names its
 * source and date). Closing used to ask for a field Linear does not have, and
 * was skipped for a project connected with OAuth alone. No real Linear account
 * is involved: what Linear answers is written by hand here.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const PROJECT = '1000000a-0000-4000-8000-000000000000'
const REPORT = '2000000b-0000-4000-8000-000000000000'
;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
const { createExternalIssue, listSyncDestinations, openIssuesForNewReport, resolveExternalIssue, shareGroupedLinearIssue } = await import('../../supabase/functions/_shared/integrations.ts')

// ── Linear's schema ─────────────────────────────────────────────────────────
type Field = { args: Record<string, string>; type: string }
const schema: Record<string, Record<string, Field>> = {}
const excerpt = readFileSync(new URL('./__fixtures__/linear-schema-excerpt.graphql', import.meta.url), 'utf8')
for (const [, name, body] of excerpt.matchAll(/^(?:type|input) (\w+) \{\n([\s\S]*?)^\}/gm)) {
  schema[name!] = {}
  for (const [, field, args, type] of body!.matchAll(/^ {2}(\w+)(?:\((.*)\))?: (\S+)$/gm)) {
    schema[name!]![field!] = { args: Object.fromEntries((args ?? '').split(', ').filter(Boolean).map((a) => a.split(': '))), type: type! }
  }
}
const bare = (type: string) => type.replace(/[[\]!]/g, '')

/** What Linear would refuse in a request: unknown fields, arguments, input keys and variable types. */
function refused({ query, variables }: { query: string; variables: Record<string, unknown> }): string[] {
  const problems: string[] = []
  const tokens = query.match(/\$?\w+!?|[{}():,]/g)!
  const declared: Record<string, string> = {}
  let i = 0
  const operation = tokens[i++]!
  if (/^\w+$/.test(tokens[i]!)) i++
  if (tokens[i] === '(') for (i++; tokens[i] !== ')'; i++) if (tokens[i]![0] === '$') { declared[tokens[i]!] = tokens[i + 2]!; i += 2 }
  if (tokens[i] === ')') i++
  const select = (type: string) => {
    for (i++; tokens[i] !== '}';) {
      const name = tokens[i++]!
      const field = schema[type]?.[name]
      if (!field) problems.push(`${type} has no field ${name}`)
      const given: string[] = []
      if (tokens[i] === '(') {
        for (i++; tokens[i] !== ')'; i++) {
          if (tokens[i] === ',') continue
          const arg = tokens[i]!
          const variable = tokens[(i += 2)]!
          given.push(arg)
          if (field && field.args[arg] !== declared[variable]) problems.push(`${name}(${arg}) is ${field.args[arg]}, not ${declared[variable]}`)
        }
        i++
      }
      for (const [arg, t] of Object.entries(field?.args ?? {})) if (t.endsWith('!') && !given.includes(arg)) problems.push(`${name} needs ${arg}`)
      const nested = tokens[i] === '{'
      if (field && nested !== bare(field.type) in schema) problems.push(`${name} ${nested ? 'has no' : 'needs'} fields`)
      if (nested) select(field ? bare(field.type) : 'unknown')
    }
    i++
  }
  select(operation === 'query' ? 'Query' : 'Mutation')
  for (const [variable, type] of Object.entries(declared)) {
    const value = variables[variable.slice(1)]
    if (type.endsWith('!') && value == null) problems.push(`${variable} is empty`)
    if (schema[bare(type)]) for (const key of Object.keys(value as object)) if (!schema[bare(type)]![key]) problems.push(`${bare(type)} has no ${key}`)
  }
  return problems
}

// ── The project and what Linear answers ─────────────────────────────────────
let db: FakeDb
let sent: Array<{ auth: string; query: string; variables: Record<string, unknown> }>
let stateNow: string
let archivedAt: string | null
let commentRefused: boolean
/** The key the next issue gets that is opened in Linear. */
let opens: string
const link = (): Row => db.tables.report_external_issues![0]!
const comments = () => sent.filter((r) => r.query.includes('commentCreate')).map((r) => r.variables.input as Row)
const moves = () => sent.filter((r) => r.query.includes('issueUpdate')).map((r) => r.variables)

beforeEach(() => {
  sent = []
  stateNow = 'started'
  archivedAt = null
  commentRefused = false
  opens = 'ENG-5'
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.startsWith('https://api.github.com/')) return Response.json({ number: 7, html_url: 'https://github.com/acme/shop/issues/7' })
    const request = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> }
    sent.push({ auth: (init.headers as Record<string, string>).Authorization!, ...request })
    const problems = refused(request)
    if (problems.length) return Response.json({ errors: problems.map((message) => ({ message })) })
    if (request.query.includes('issueCreate')) return Response.json({ data: { issueCreate: { success: true, issue: { id: 'uuid-5', identifier: opens, url: `https://linear.app/acme/issue/${opens}` } } } })
    if (request.query.includes('issueUpdate')) { stateNow = 'completed'; return Response.json({ data: { issueUpdate: { success: true } } }) }
    if (request.query.includes('commentCreate')) return commentRefused ? Response.json({ errors: [{ message: 'no access to comments' }] }) : Response.json({ data: { commentCreate: { success: true } } })
    return Response.json({ data: { issue: { id: 'uuid-5', identifier: 'ENG-5', archivedAt, state: { type: stateNow }, team: { states: { nodes: [{ id: 's-1', name: 'Todo', type: 'unstarted' }, { id: 's-3', name: 'Shipped', type: 'completed' }] } } } } })
  }))
  db = makeFakeDb({
    project_settings: [{ project_id: PROJECT, linear_access_token_ref: 'oauth-token', linear_api_key_ref: null, linear_team_id: 'team-1' }],
    project_integrations: [],
    report_external_issues: [{ id: 'link-1', report_id: REPORT, project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: null }],
  })
})

it('the check itself finds what Linear does not have', () => {
  const v = { identifier: 'ENG-5' }
  expect(refused({ query: 'query Q($identifier: String!) { issueByIdentifier(identifier: $identifier) { id } }', variables: v })).toContain('Query has no field issueByIdentifier')
  expect(refused({ query: 'query Q($id: ID!) { issue(id: $id) { id } }', variables: { id: 'ENG-5' } })).toEqual(['issue(id) is String!, not ID!'])
  expect(refused({ query: 'mutation M($id: String!) { issueUpdate(id: $id) { success } }', variables: { id: 'ENG-5' } })).toEqual(['issueUpdate needs input'])
})

describe('a report that is closed as fixed', () => {
  it('completes its Linear issue with OAuth alone, in requests Linear knows', async () => {
    await resolveExternalIssue(REPORT, PROJECT, db as never)
    expect(sent.flatMap(refused)).toEqual([])
    expect(sent.map((r) => r.auth)).toEqual(['Bearer oauth-token', 'Bearer oauth-token'])
    expect(sent[0]!.variables).toEqual({ id: 'ENG-5' })
    expect(moves()).toEqual([{ id: 'uuid-5', input: { stateId: 's-3' } }])
    expect(link().resolved_at).toEqual(expect.any(String))
  })

  it.each(['completed', 'canceled', 'duplicate'])('leaves an issue that is already %s in its state', async (state) => {
    stateNow = state
    await resolveExternalIssue(REPORT, PROJECT, db as never)
    expect(sent).toHaveLength(1)
    expect(moves()).toEqual([])
    expect(link().resolved_at).toEqual(expect.any(String))
  })

  it.each([
    ['Linear is paused', () => { db.tables.project_integrations!.push({ project_id: PROJECT, integration_type: 'linear', config: {}, is_active: false }) }],
    ['Linear is not connected', () => { db.tables.project_settings![0]!.linear_access_token_ref = null }],
    ['the connections cannot be read', () => { db.options.failRead = (table) => (table === 'project_integrations' ? 'connection lost' : null) }],
  ])('sends nothing when %s', async (_case, change) => {
    change()
    await resolveExternalIssue(REPORT, PROJECT, db as never)
    expect(sent).toEqual([])
    expect(link().resolved_at).toBeNull()
  })
})

describe('two reports linked to one Linear issue', () => {
  const OTHER = '4000000d-0000-4000-8000-000000000000'
  let first: Row
  let second: Row
  const linkOf = (id: string) => db.tables.report_external_issues!.find((l) => l.report_id === id)!
  const fix = async (report: Row) => {
    report.status = 'fixed'
    await resolveExternalIssue(report.id as string, PROJECT, db as never)
  }
  beforeEach(() => {
    first = { id: REPORT, project_id: PROJECT, status: 'classified', report_group_id: 'group-1' }
    second = { id: OTHER, project_id: PROJECT, status: 'classified', report_group_id: 'group-1' }
    db.tables.reports = [first, second]
    link().reports = first
    db.tables.report_external_issues!.push({ id: 'link-2', report_id: OTHER, project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: null, reports: second })
  })

  it('the first one fixed leaves the issue open and says so there, the last one completes it', async () => {
    await fix(first)
    expect(moves()).toEqual([])
    expect(comments()).toEqual([{ issueId: 'uuid-5', body: expect.stringContaining('stays open') }])
    expect(sent.flatMap(refused)).toEqual([])
    expect(linkOf(REPORT).resolved_at).toEqual(expect.any(String))
    expect(linkOf(OTHER).resolved_at).toBeNull()
    expect(second.status).toBe('classified')

    await fix(second)
    expect(moves()).toEqual([{ id: 'uuid-5', input: { stateId: 's-3' } }])
    expect(comments()).toHaveLength(1)
    expect(linkOf(OTHER).resolved_at).toEqual(expect.any(String))
  })

  it('finds the other report by the id of the issue too, as the Linear agent links it', async () => {
    linkOf(OTHER).external_id = 'uuid-5'
    await fix(first)
    expect(moves()).toEqual([])
    linkOf(REPORT).resolved_at = null
    first.status = 'classified'
    await fix(second)
    expect(moves()).toEqual([])
  })

  it.each(['fixed', 'verified', 'resolved', 'dismissed'])('another report that is %s does not hold the issue open', async (status) => {
    second.status = status
    await fix(first)
    expect(moves()).toHaveLength(1)
    expect(comments()).toEqual([])
  })

  it('a report of another app with the same key does not count', async () => {
    linkOf(OTHER).project_id = 'another-app'
    await fix(first)
    expect(moves()).toHaveLength(1)
  })

  it('a reopened report holds the issue open again, and completes it when it is fixed last', async () => {
    await fix(first)
    first.status = 'reopened'
    await fix(second)
    expect(moves()).toEqual([])
    await fix(first)
    expect(moves()).toHaveLength(1)
  })

  it('a comment that Linear refuses changes nothing else', async () => {
    commentRefused = true
    await fix(first)
    expect(moves()).toEqual([])
    expect(linkOf(REPORT).resolved_at).toEqual(expect.any(String))
  })

  it('leaves the issue open when the other reports cannot be read', async () => {
    let reads = 0
    db.options.failRead = (table) => (table === 'report_external_issues' && ++reads > 1 ? 'connection lost' : null)
    await fix(first)
    expect(moves()).toEqual([])
    expect(comments()).toEqual([])
    expect(linkOf(REPORT).resolved_at).toBeNull()
  })

  it('a new report of the group still shares the issue that stayed open', async () => {
    await fix(first)
    const third = { id: '5000000e-0000-4000-8000-000000000000', project_id: PROJECT, status: 'classified', report_group_id: 'group-1' }
    db.tables.reports!.push(third)
    expect(await openIssuesForNewReport(db as never, PROJECT, { id: third.id, summary: 'x', description: 'x', category: 'bug', severity: 'high' })).toEqual([])
    expect(linkOf(third.id).external_id).toBe('ENG-5')
  })

  const dismiss = async (report: Row) => {
    report.status = 'dismissed'
    await resolveExternalIssue(report.id as string, PROJECT, db as never, { dismissed: true })
  }

  it.each(['fixed', 'verified', 'resolved'])('the last open one dismissed completes the issue when the other is %s', async (status) => {
    first.status = status
    await dismiss(second)
    expect(moves()).toEqual([{ id: 'uuid-5', input: { stateId: 's-3' } }])
    expect(comments()).toEqual([])
    expect(sent.flatMap(refused)).toEqual([])
    expect(linkOf(OTHER).resolved_at).toEqual(expect.any(String))
  })

  it.each([['all of them were dismissed', 'dismissed'], ['another one is open', 'classified']])('a dismissal leaves the issue alone when %s', async (_case, status) => {
    first.status = status
    await dismiss(second)
    expect(moves()).toEqual([])
    expect(comments()).toEqual([])
    expect(linkOf(OTHER).resolved_at).toBeNull()
  })

  it('a dismissal leaves the issue alone when the other reports cannot be read', async () => {
    first.status = 'fixed'
    let reads = 0
    db.options.failRead = (table) => (table === 'report_external_issues' && ++reads > 1 ? 'connection lost' : null)
    await dismiss(second)
    expect(moves()).toEqual([])
    expect(linkOf(OTHER).resolved_at).toBeNull()
  })

  it('a dismissal never closes an issue in another tracker', async () => {
    first.status = 'fixed'
    linkOf(OTHER).system = 'github'
    db.tables.project_integrations = [{ id: 'i-1', project_id: PROJECT, integration_type: 'github', config: { owner: 'acme', repo: 'shop' }, is_active: true }]
    await dismiss(second)
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
  })

  it('a report that Linear itself closed is not sent back there', async () => {
    linkOf(REPORT).resolved_at = '2026-12-20T10:00:00Z'
    first.status = 'fixed'
    await resolveExternalIssue(REPORT, PROJECT, db as never, { endedInLinear: true })
    expect(sent).toEqual([])
  })
})

describe('the last open report of a fixed bug completes the Linear issue when it is dismissed', () => {
  const FIXED = '4000000d-0000-4000-8000-000000000000'
  let last: Row
  beforeEach(() => {
    const fixed: Row = { id: FIXED, project_id: PROJECT, status: 'fixed' }
    last = { id: REPORT, project_id: PROJECT, status: 'classified', created_at: '2026-01-01T00:00:00Z', reopened_at: null, closed_reason: null, reporter_token_hash: null, reporter_kind: null, source: 'widget', custom_metadata: null }
    db.tables.reports = [fixed, last]
    link().reports = last
    db.tables.report_external_issues!.push({ id: 'link-2', report_id: FIXED, project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: '2026-12-20T10:00:00Z', reports: fixed })
  })

  const dismissedByPerson = async (closedReason: string | null) => {
    const { runStatusTransitionSideEffects } = await import('../../supabase/functions/_shared/report-transition.ts')
    last.status = 'dismissed'
    runStatusTransitionSideEffects(db as never, { reportId: REPORT, projectId: PROJECT, previousStatus: 'classified', newStatus: 'dismissed', closedReason, actor: { kind: 'admin', id: 'u-1' }, reporterTokenHash: null } as never)
  }

  it.each(['wont_fix', 'working_as_intended', 'not_reproducible', 'false_alarm', 'accepted_risk', null])('by a person, as %s', async (reason) => {
    await dismissedByPerson(reason)
    await vi.waitFor(() => expect(moves()).toHaveLength(1))
  })

  // An issue is completed by a dismissal only when somebody decided about the bug itself.
  it.each(['expired_no_progress', 'deferred_over_cap', 'moved_to_other_app', 'spam', 'sample_data'])('not by a person, as %s', async (reason) => {
    await dismissedByPerson(reason)
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual([])
  })

  /** Groups the last report under PARENT, which is not linked to the issue. */
  const PARENT = '6000000f-0000-4000-8000-000000000000'
  const duplicateOf = (status: string, project = PROJECT) => {
    last.report_group_id = 'group-1'
    db.tables.reports!.push({ id: PARENT, project_id: project, status, report_group_id: 'group-1' })
    db.tables.report_groups = [{ id: 'group-1', project_id: PROJECT, canonical_report_id: PARENT }]
  }

  it.each(['fixed', 'resolved', 'verified'])('by a person, as a duplicate of a report that is %s', async (status) => {
    duplicateOf(status)
    db.tables.report_external_issues!.pop()
    await dismissedByPerson('duplicate')
    await vi.waitFor(() => expect(moves()).toHaveLength(1))
  })

  it.each(['classified', 'fixing', 'reopened', 'dismissed'])('not as a duplicate of a report that is %s', async (status) => {
    duplicateOf(status)
    await dismissedByPerson('duplicate')
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual([])
  })

  it('not as a duplicate when nothing says of which report, or the report is in another app', async () => {
    await dismissedByPerson('duplicate')
    duplicateOf('fixed', 'another-app')
    await dismissedByPerson('duplicate')
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual([])
  })

  it('not as a duplicate of a fixed report while another linked report is open', async () => {
    duplicateOf('fixed')
    const open: Row = { id: '7000000f-0000-4000-8000-000000000000', project_id: PROJECT, status: 'classified' }
    db.tables.reports!.push(open)
    db.tables.report_external_issues!.push({ id: 'link-3', report_id: open.id, project_id: PROJECT, system: 'linear', external_id: 'ENG-5', resolved_at: null, reports: open })
    await dismissedByPerson('duplicate')
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 30))
    expect(moves()).toEqual([])
    expect(comments()).toEqual([])
    expect(link().resolved_at).toBeNull()
  })

  it('not by being set aside because it is old', async () => {
    // An end user's report is never set aside (stuck-causes.ts planExpiry).
    last.reporter_kind = 'machine'
    const { expireReports } = await import('../../supabase/functions/_shared/report-expiry.ts')
    const [result] = await expireReports(db as never, [REPORT], { now: new Date('2026-12-23T00:00:00Z'), by: 'u-1' })
    expect(result).toMatchObject({ ok: true })
    expect(last.status).toBe('dismissed')
    expect(sent).toEqual([])
  })

  it.each(['duplicate', 'over the cap'])('not by the clean-up of code audit reports: %s', async (why) => {
    const { applyCollapse } = await import('../../supabase/functions/api/routes/work-collapse.ts')
    const audit = { source: 'code_audit', parent_report_id: null, pattern_key: null, affected_screens: null, title: 'Unused file', status: 'classified', project_id: PROJECT, custom_metadata: null, created_at: '2026-01-02T00:00:00Z' }
    const finding = { title: 'Unused file', severity: 'low', file: 'src/a.ts', line: 1, rule: 'dead-code', evidenceLine: 'export const a = 1', userImpact: 'None.', fix: 'Remove the file.', doneWhen: 'The file is gone.', check: { kind: 'pattern', summary: 'Nothing imports it.' }, screen: 'src/a.ts' }
    Object.assign(last, audit)
    const parent = { ...audit, id: '5000000e-0000-4000-8000-000000000000', created_at: '2026-01-01T00:00:00Z' }
    db.tables.reports!.push(parent)
    db.tables.fix_attempts = []
    db.tables.code_audit_deferred = []
    db.tables.project_settings![0]!.code_audit_open_cap = 1
    const body = why === 'duplicate'
      ? { groups: [{ parentId: parent.id, childIds: [REPORT], patternKey: 'code:dead', title: null, screens: [] }], cap: null }
      : { groups: [], cap: { candidates: [{ reportId: REPORT, finding }] } }
    const out = await applyCollapse(db as never, { projectId: PROJECT, tag: 'collapse_2026_12_23', apply: true, ...body } as never, new Date('2026-12-23T00:00:00Z'))
    expect(out).toMatchObject(why === 'duplicate' ? { children: 1 } : { cap: { deferred: 1 } })
    expect(last.status).toBe('dismissed')
    expect(sent).toEqual([])
  })

  it('by the verdict of a coding agent', () => {
    const verdict = readFileSync(new URL('../../supabase/functions/_shared/no-pr-verdict.ts', import.meta.url), 'utf8')
    expect(verdict).toContain('resolveExternalIssue(target.reportId, target.projectId, db as never, { dismissed: true })')
  })
})

it('a report sent to Linear opens an issue in a request Linear knows, and closing the report completes that issue', async () => {
  db.tables.report_external_issues = []
  const report = { id: REPORT, summary: 'Paywall is blank', description: 'x', category: 'bug', severity: 'high' }
  expect(await createExternalIssue(db as never, PROJECT, report)).toEqual([{ externalId: 'ENG-5', url: 'https://linear.app/acme/issue/ENG-5', provider: 'linear' }])
  expect(sent.flatMap(refused)).toEqual([])
  expect(db.tables.report_external_issues).toMatchObject([{ report_id: REPORT, project_id: PROJECT, system: 'linear', external_id: 'ENG-5', external_url: 'https://linear.app/acme/issue/ENG-5' }])
  await resolveExternalIssue(REPORT, PROJECT, db as never)
  expect(moves()).toEqual([{ id: 'uuid-5', input: { stateId: 's-3' } }])
})

describe('a new report and the issue of a report like it', () => {
  const NEW = '3000000c-0000-4000-8000-000000000000'
  const report = { id: NEW, summary: 'Paywall is blank', description: 'x', category: 'bug', severity: 'high' }
  const linksOf = (id: string) => db.tables.report_external_issues!.filter((l) => l.report_id === id).map((l) => l.external_id)
  const grouped = (id: string, group: string | null, project = PROJECT): Row => ({ id, project_id: project, report_group_id: group })
  /** REPORT is linked to ENG-5; a new issue would be ENG-9. */
  const seed = (first: Row, second: Row) => {
    db.tables.reports = [first, second]
    link().reports = first
    opens = 'ENG-9'
  }
  const file = () => openIssuesForNewReport(db as never, PROJECT, report)

  it('grouped with a report whose issue is open: it shares that issue', async () => {
    seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1'))
    link().external_url = 'https://linear.app/acme/issue/ENG-5'
    expect(await file()).toEqual([])
    expect(sent.flatMap(refused)).toEqual([])
    expect(linksOf(NEW)).toEqual(['ENG-5'])
    expect(db.tables.report_external_issues!.at(-1)).toMatchObject({ project_id: PROJECT, system: 'linear', external_url: 'https://linear.app/acme/issue/ENG-5' })
  })

  it('sharing the Linear issue leaves the other trackers alone: GitHub gets its own', async () => {
    seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1'))
    db.tables.project_integrations = [{ id: 'i-1', project_id: PROJECT, integration_type: 'github', config: { owner: 'acme', repo: 'shop' }, is_active: true }]
    await file()
    expect(linksOf(NEW)).toEqual(['ENG-5', '7'])
  })

  it.each<[string, () => void]>([
    ['not grouped yet', () => seed(grouped(REPORT, null), grouped(NEW, null))],
    ['grouped with other reports', () => seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-2'))],
    ['grouped, but the issue is linked in another app', () => { seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1')); link().project_id = 'another-app' }],
    ['grouped, but the issue was completed from here', () => { seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1')); link().resolved_at = '2026-12-20T10:00:00Z' }],
    ['grouped, but the issue is completed', () => { seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1')); stateNow = 'completed' }],
    ['grouped, but the issue is canceled', () => { seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1')); stateNow = 'canceled' }],
    ['grouped, but the issue was deleted', () => { seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1')); archivedAt = '2026-12-20T10:00:00Z' }],
    ['the group cannot be read', () => { seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1')); db.options.failRead = (table) => (table === 'reports' ? 'connection lost' : null) }],
  ])('%s: it opens its own', async (_case, setUp) => {
    setUp()
    expect(await file()).toMatchObject([{ externalId: 'ENG-9' }])
    expect(linksOf(NEW)).toEqual(['ENG-9'])
  })

  it('while Linear is paused, it sends nothing there and the other trackers still get theirs', async () => {
    seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1'))
    db.tables.project_integrations = [
      { id: 'i-1', project_id: PROJECT, integration_type: 'linear', config: {}, is_active: false },
      { id: 'i-2', project_id: PROJECT, integration_type: 'github', config: { owner: 'acme', repo: 'shop' }, is_active: true },
    ]
    expect(await listSyncDestinations(db as never, PROJECT)).toEqual(['github'])
    await file()
    expect(sent).toEqual([])
    expect(linksOf(NEW)).toEqual(['7'])
  })

  it('when the connections cannot be read, it sends nothing and says so', async () => {
    seed(grouped(REPORT, null), grouped(NEW, null))
    db.options.failRead = (table) => (table === 'project_integrations' ? 'connection lost' : null)
    await expect(file()).rejects.toThrow('connection lost')
    expect(sent).toEqual([])
  })

  it('a repeat that takes over its diagnosis (BL-299) is linked to the open issue, and never opens one', async () => {
    db.tables.project_integrations = [{ id: 'i-1', project_id: PROJECT, integration_type: 'github', config: { owner: 'acme', repo: 'shop' }, is_active: true }]
    seed(grouped(REPORT, 'group-1'), grouped(NEW, 'group-1'))
    expect(await shareGroupedLinearIssue(db as never, PROJECT, NEW)).toBe(true)
    expect(linksOf(NEW)).toEqual(['ENG-5'])

    db.tables.report_external_issues!.pop()
    stateNow = 'completed'
    expect(await shareGroupedLinearIssue(db as never, PROJECT, NEW)).toBe(false)
    expect(linksOf(NEW)).toEqual([])
    expect(sent.filter((r) => r.query.includes('issueCreate'))).toEqual([])
  })

  it('never asks Linear for an issue with similar words', async () => {
    seed(grouped(REPORT, null), grouped(NEW, null))
    await file()
    expect(sent.filter((r) => !r.query.includes('issueCreate'))).toEqual([])
  })
})
