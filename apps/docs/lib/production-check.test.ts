import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  CHECK_NEXT,
  checkClaim,
  checkRows,
  checkTally,
  cleanLine,
  pagesRead,
  type CheckReport,
  UNREACHABLE_ADDRESS_MESSAGE,
  allFindingsPrompt,
  cachedFromSearch,
  cachedNotice,
  checkErrorMessage,
  findingPrompt,
  checkIdFromLocation,
  countLine,
  didNotRunWords,
  groupBySeverity,
  isCheckReportPath,
  loadCheck,
  reportShareUrl,
  srcFromSearch,
  urlFromSearch,
  startCheck,
  type CheckFinding,
} from './production-check'

const ID = '0b7c6f3e-2a51-4c8e-9d1f-5a6b7c8d9e0f'
const f = (severity: CheckFinding['severity'], rule: string): CheckFinding => ({ rule, severity, title: rule, why: 'w', fix: 'f' })

describe('report location', () => {
  it('reads the id from ?id= and from /check/<uuid>, nothing else', () => {
    expect(checkIdFromLocation('/mushi-mushi/docs/check', `?id=${ID}`)).toBe(ID)
    expect(checkIdFromLocation(`/mushi-mushi/docs/check/${ID}`, '')).toBe(ID)
    expect(checkIdFromLocation('/mushi-mushi/docs/check', '?id=../../etc')).toBeNull()
    expect(checkIdFromLocation('/mushi-mushi/docs/check', '')).toBeNull()
    expect(isCheckReportPath(`/mushi-mushi/docs/check/${ID}/`)).toBe(true)
    expect(isCheckReportPath('/mushi-mushi/docs/check/not-a-report')).toBe(false)
  })

  it('shares the query-string link', () => {
    expect(reportShareUrl(ID)).toMatch(new RegExp(`/check\\?id=${ID}$`))
  })

  it('passes a clean ?src= through and drops anything else', () => {
    expect(srcFromSearch('?src=hn')).toBe('hn')
    expect(srcFromSearch('?src=<script>')).toBeNull()
    expect(srcFromSearch('')).toBeNull()
  })
})

describe('urlFromSearch', () => {
  it('pre-fills an http(s) address from ?url=, and nothing else', () => {
    expect(urlFromSearch('?src=outreach&url=https%3A%2F%2Fgetboativa.com%2F')).toBe('https://getboativa.com/')
    expect(urlFromSearch('?url=http://example.com/a?b=1')).toBe('http://example.com/a?b=1')
    expect(urlFromSearch('?url=javascript%3Aalert(1)')).toBeNull()
    expect(urlFromSearch('?url=not a url')).toBeNull()
    expect(urlFromSearch('?url=https://x.com/' + 'a'.repeat(2050))).toBeNull()
    expect(urlFromSearch('')).toBeNull()
  })
})

describe('cachedNotice', () => {
  it('says a same-day repeat is the earlier report, and whether an email went out', () => {
    expect(cachedNotice(false, true, true)).toBeNull()
    expect(cachedNotice(true, false, false)).toMatch(/already checked in the last 24 hours/)
    expect(cachedNotice(true, true, true)).toMatch(/We emailed you the link\.$/)
    expect(cachedNotice(true, true, false)).toMatch(/No email was sent/)
  })
})

describe('prompts for an AI builder', () => {
  it('uses the finding’s prompt, and the fix text for a report stored before prompts existed', () => {
    expect(findingPrompt({ prompt: 'Fix /open.', fix: 'Open the console.' })).toBe('Fix /open.')
    expect(findingPrompt({ fix: 'Open the console.' })).toBe('Open the console.')
    expect(findingPrompt({ prompt: '  ', fix: 'Open the console.' })).toBe('Open the console.')
  })

  it('copies every finding as one numbered prompt, worst first', () => {
    const all = allFindingsPrompt('https://kensaur.us/my-app/', [
      { ...f('low', 'a'), prompt: 'Add a description.' },
      { ...f('high', 'b'), prompt: 'Fix the blank page /.' },
      f('medium', 'c'),
    ])
    expect(all.split('\n')).toEqual([
      'A check of my published site kensaur.us/my-app found 3 problems. Fix them one at a time, in this order, and tell me what you changed after each one.',
      '',
      '1. Fix the blank page /.',
      '2. f',
      '3. Add a description.',
    ])
    expect(allFindingsPrompt('https://a.app', [{ ...f('low', 'a'), prompt: 'Only one.' }])).toBe('Only one.')
    expect(allFindingsPrompt('https://a.app', [])).toBe('')
  })

  it('reads the landing box’s cached mark, and lists the no-code guide before the editor quickstart', () => {
    expect(cachedFromSearch(`?id=${ID}&cached=1`)).toBe(true)
    expect(cachedFromSearch(`?id=${ID}`)).toBe(false)
    expect(cachedFromSearch('?cached=true')).toBe(false)
    expect(CHECK_NEXT.heading).toBe('Next: let your users tell you what else is broken.')
    expect(CHECK_NEXT.primary.label).toBe('Add the report button (Lovable or Bolt, about 5 minutes)')
    expect(CHECK_NEXT.primary.href).toBe('/quickstart/lovable-bolt?src=check-result')
    expect(CHECK_NEXT.secondary.label).toBe('I use Cursor or Claude Code')
    expect(JSON.stringify(CHECK_NEXT)).not.toMatch(/install/i)
  })

  it('offers to save the report to a free account: sign-up carries it and says what is kept', () => {
    const claim = checkClaim(ID)
    expect(claim.href).toBe(`https://mushi.kensaur.us/signup?src=check-result&check=${ID}`)
    expect(claim.ctaId).toBe('check_next_claim')
    // A promise the product keeps: the account shows the report; nothing watches the site.
    expect(claim.label).toBe('Save this report to a free account')
    expect(claim.label.toLowerCase()).not.toMatch(/watch|monitor/)
    // D5: what is stored and for how long, in the line under the button.
    expect(claim.privacy).toContain('deleted 90 days after the check')
    expect(claim.privacy).toContain('only what any visitor of your site can see')
  })
})

describe('grouping', () => {
  it('groups high → low and drops empty groups', () => {
    const groups = groupBySeverity([f('low', 'a'), f('high', 'b'), f('low', 'c')])
    expect(groups.map((g) => [g.label, g.items.map((i) => i.rule)])).toEqual([
      ['Fix first', ['b']],
      ['Nice to fix', ['a', 'c']],
    ])
  })

  it('counts in plain words', () => {
    expect(countLine([f('high', 'a'), f('high', 'b'), f('medium', 'c')])).toBe('2 to fix first, 1 to fix soon')
    expect(countLine([])).toMatch(/^Nothing to fix/)
  })
})

describe('API calls', () => {
  it('posts url, email and src; surfaces the server message on a refusal', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ok: false, error: { message: 'You can run 5 checks an hour. Try again later.' } }, { status: 429 }))
    const r = await startCheck({ url: 'acme.app', email: 'a@acme.app', src: 'hn' }, fetchImpl as unknown as typeof fetch)
    expect(r).toEqual({ ok: false, status: 429, message: 'You can run 5 checks an hour. Try again later.' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/v1\/public\/production-check$/)
    expect(JSON.parse(String(init.body))).toEqual({ url: 'acme.app', email: 'a@acme.app', src: 'hn' })
  })

  it('an address that leads nowhere reads "check the spelling"; a private one keeps the API’s own words', async () => {
    const refuse = (message: string) =>
      vi.fn(async () => Response.json({ ok: false, error: { code: 'NOT_PUBLIC', message } }, { status: 400 })) as unknown as typeof fetch
    const typo = await startCheck({ url: 'my-ap.lovable.app' }, refuse('That address does not lead to a public website we can reach.'))
    expect(typo).toMatchObject({ ok: false, code: 'NOT_PUBLIC', message: UNREACHABLE_ADDRESS_MESSAGE })
    expect(UNREACHABLE_ADDRESS_MESSAGE).toMatch(/^We couldn’t reach that address\. Check the spelling, or paste the link you share with your users/)
    const local = 'That is a private or local address, so only you can open it. Paste the public link you share with your users (for example https://my-app.lovable.app).'
    expect(await startCheck({ url: 'localhost' }, refuse(local))).toMatchObject({ ok: false, message: local })
    expect(checkErrorMessage('RATE_LIMITED', 'You can run 5 checks an hour. Try again later.')).toBe('You can run 5 checks an hour. Try again later.')
  })

  it('a network failure is a plain message, not a throw', async () => {
    const r = await loadCheck(ID, (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch)
    expect(r.ok).toBe(false)
  })
})

describe('what was checked', () => {
  const clean: CheckReport['summary'] = {
    pages: [
      { path: '/', status: 200 },
      { path: '/pricing', status: 200 },
      { path: '/about', status: 200 },
    ],
    headers: { 'content-security-policy': true, 'strict-transport-security': true, 'x-content-type-options': true, 'referrer-policy': true },
    https: 'ok',
    linksChecked: 12,
    imagesChecked: 4,
    scriptsChecked: 3,
    scriptsWithSourceMaps: 0,
    incomplete: ['the page /blog'],
  }

  it('lists every check of a clean report as passed, in plain words', () => {
    const rows = checkRows(clean, [])
    expect(rows.every((r) => r.status === 'passed')).toBe(true)
    expect(rows.map((r) => r.label)).toEqual([
      'Pages open',
      'Title, description and language',
      'Share preview picture',
      'Files load over https',
      'Links',
      'Images',
      'HTTPS',
      'Content-Security-Policy header',
      'Strict-Transport-Security header',
      'X-Content-Type-Options header',
      'Referrer-Policy header',
      'Source maps',
    ])
    const detail = (id: string) => rows.find((r) => r.id === id)?.detail
    expect(detail('pages')).toBe('3 pages of 3 opened without an error')
    expect(detail('links')).toBe('12 links checked, none broken')
    expect(detail('images')).toBe('4 images checked, all load')
    expect(detail('https')).toBe('http:// sends visitors to https://')
    expect(detail('source_maps')).toBe('No source maps published (3 scripts checked)')
    expect(checkTally(rows)).toBe('12 checks passed')
    expect(cleanLine(clean)).toBe('No problems found on 3 pages')
    expect(cleanLine({ pages: [{ path: '/', status: 200 }] })).toBe('No problems found on 1 page')
    expect(cleanLine({})).toMatch(/^Nothing to fix/)
    // A page that errored or never loaded is not counted as clean.
    expect(cleanLine({ pages: [{ path: '/', status: 200 }, { path: '/blog', status: null, error: 'timeout' }, { path: '/x', status: 500 }] }))
      .toBe('No problems found on 1 page')
    expect(cleanLine({ pages: [{ path: '/', status: null, error: 'timeout' }] })).toMatch(/^Nothing to fix/)
  })

  it('marks a check with a finding as failed, with the finding title', () => {
    const rows = checkRows({ ...clean, headers: { ...clean.headers, 'content-security-policy': false } }, [
      { ...f('low', 'missing_csp'), title: 'No Content-Security-Policy' },
      { ...f('high', 'broken_links'), title: '2 links are broken' },
    ])
    expect(rows.find((r) => r.id === 'header_missing_csp')).toMatchObject({ status: 'failed', detail: 'No Content-Security-Policy' })
    expect(rows.find((r) => r.id === 'links')).toMatchObject({ status: 'failed', detail: '2 links are broken' })
    expect(checkTally(rows)).toBe('10 checks passed, 2 found a problem')
  })

  it('says what did not run instead of passing it', () => {
    const rows = checkRows(
      { pages: [{ path: '/', status: 200 }], headers: {}, https: 'unknown', linksChecked: 0, scriptsChecked: 0, incomplete: ['the script check', 'the plain fetch of the home page'] },
      [],
    )
    const status = (id: string) => rows.find((r) => r.id === id)?.status
    expect(status('https')).toBe('not_checked')
    expect(status('header_missing_hsts')).toBe('not_checked')
    expect(status('links')).toBe('not_checked')
    expect(rows.find((r) => r.id === 'source_maps')).toMatchObject({ status: 'not_checked', detail: 'The script check did not finish' })
    // A report stored before images were checked gets no image row at all.
    expect(rows.some((r) => r.id === 'images')).toBe(false)
    // A page that answered with an error is not a pass even without a finding.
    expect(checkRows({ pages: [{ path: '/', status: 200 }, { path: '/x', status: null }] }, [])[0]).toMatchObject({
      status: 'not_checked',
      detail: '1 page of 2 opened without an error',
    })
  })

  it('names every page it read and every page it could not', () => {
    const { pages, unfinished } = pagesRead({
      pages: [
        { path: '/', status: 200 },
        { path: '/gone', status: 404 },
        { path: '/slow', status: null, error: 'Timed out' },
      ],
      incomplete: ['the page /blog', 'the script check'],
    })
    expect(pages).toEqual([
      { path: '/', state: 'opened', detail: 'Opened' },
      { path: '/gone', state: 'error', detail: 'Answered with error 404' },
      { path: '/slow', state: 'not_read', detail: 'Timed out' },
      { path: '/blog', state: 'not_read', detail: 'It did not finish loading during the check' },
    ])
    expect(unfinished).toEqual(['the script check'])
  })

  it('keeps the passed wording of the clean-report email (server passedChecks)', () => {
    const route = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'server', 'supabase', 'functions', 'api', 'routes', 'production-check.ts'),
      'utf8',
    )
    for (const phrase of ['opened without an error', 'checked, none broken', 'checked, all load', 'http:// sends visitors to https://', 'No source maps published', 'Nothing to fix on the pages Mushi Mushi could read']) {
      expect(route).toContain(phrase)
    }
  })
})

// Completion review 2026-12-14: out of capacity (the checker's own Firecrawl) read "did not finish".
describe('didNotRunWords', () => {
  it('says the check did not run, with the reason, and that it is not a result', () => {
    const w = didNotRunWords('acme.app', 'The checker is out of capacity right now. Try again tomorrow.')
    expect(w.heading).toBe('The check of acme.app did not run')
    expect(w.line).toBe('Did not run: The checker is out of capacity right now. Try again tomorrow. Nothing on your site was checked, so this is not a result about it.')
    expect(`${w.heading} ${w.line}`).not.toMatch(/fail|did not finish/i)
  })
})
