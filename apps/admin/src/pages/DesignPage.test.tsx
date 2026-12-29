/**
 * @vitest-environment jsdom
 */

/**
 * Design system: files to fix first, then the checks and the tokens, beside the one in hand. A set that is
 * still being read never shows the old set's tokens; queued edits survive another row and another set; an app
 * without token files gets one first step.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  wide: true,
  canEdit: true,
  project: 'p1' as string | null,
  reads: {} as Record<string, unknown>,
  reload: vi.fn(),
  fetch: vi.fn(),
  mutate: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() },
}))
vi.mock('../lib/supabase', () => ({ apiFetch: mocks.fetch, invalidateApiCache: vi.fn(), apiFetchMutate: mocks.mutate }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const key = Object.keys(mocks.reads).find((k) => path?.endsWith(k))
    return key ? mocks.reads[key] : { data: null, loading: false, error: null, reload: mocks.reload }
  },
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [() => {}, mocks.wide] }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: mocks.canEdit }) }))
vi.mock('../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => mocks.project }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: unknown }) => createElement('header', null, strip as never) }))
vi.mock('../components/NoAppState', () => ({ NoAppState: ({ purpose }: { purpose: string }) => createElement('p', null, `No app: ${purpose}`) }))

import { comprehensionProblems } from '../lib/comprehension'
import { DesignPage, designNotSetUp } from './DesignPage'

/** Made-up colours of the app under test, not the console's. */
const hex = (digits: string) => `#${digits}`
const now = new Date().toISOString()
const token = (path: string, type: string, display: string, o: object = {}) => ({ path, type, group: path.split('.')[0], display, hex: type === 'color' ? display : null, px: type === 'dimension' ? parseFloat(display) : null, cssVar: null, ts: null, rn: null, aliasOf: null, value: display, description: null, file: 'tokens/base.json', role: 'source', ...o })
const finding = (file: string, line: number, severity = 'error') => ({ rule_id: 'off_token_color', severity, file_path: file, line, col: null, value: hex('1B1B1B'), message: 'A colour that is not a token', suggestion: null })
const RUN = { runId: 'r1', status: 'warn', score: 38, scannedFiles: 41, scannedLines: 9000, matchedFiles: 41, truncated: false, commitSha: 'abcdef1234', startedAt: now, completedAt: now, breakdown: [], counts: { off_token_color: 3 }, storedFindings: 3, error: null }
const DESIGN = {
  state: 'drift',
  reason: null,
  manifest: { present: true, path: 'mushi.recipe.json' },
  snapshot: { id: 's1', capturedAt: now, commitSha: 'abcdef1234', source: 'repo_file' },
  sets: [{ name: 'day', kind: 'default', active: true, files: [], tokenCount: 3 }, { name: 'night', kind: 'direction', active: false, files: [], tokenCount: 3 }],
  activeSet: 'day',
  shownSet: 'day',
  tokens: [token('color.ink', 'color', hex('1A1A1A')), token('color.paper', 'color', hex('FFFFFF')), token('space.md', 'dimension', '16px')],
  contrast: [{ fg: 'color.ink', bg: 'color.paper', fgHex: hex('1A1A1A'), bgHex: hex('FFFFFF'), ratio: 17.4, min: 4.5, pass: true, use: 'Body', problem: null }],
  cssScopes: [],
  components: [],
  issues: [],
  rules: [{ id: 'off_token_color', enabled: true, severity: 'warn', allowValues: [], allowFiles: [], fromManifest: false }],
  deviance: { latest: RUN, trend: [], topFindings: [finding('src/top.tsx', 1)] },
  editable: { enabled: true, reason: null, manifestWritable: true, tokenFiles: ['tokens/base.json'] },
  lastError: null,
  historyCount: 1,
}
const STORED = { latest: RUN, trend: [], findings: [finding('src/shop.tsx', 12, 'warn'), finding('src/basket.tsx', 4), finding('src/basket.tsx', 9)] }
const got = (data: unknown, over: object = {}) => ({ data, loading: false, error: null, reload: mocks.reload, ...over })
const read = (over: object = {}) => (mocks.reads['/design'] = got({ ...DESIGN, ...over }))

let host: HTMLDivElement
let root: Root
let address = ''
function Address() {
  address = useLocation().search
  return null
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  Object.assign(mocks, { wide: true, canEdit: true, project: 'p1' })
  mocks.fetch.mockResolvedValue({ ok: true, data: { ...STORED, latest: RUN } })
  mocks.reads = { '/design/deviance?limit=200': got(STORED), '/design/settings': got({ threshold: 40, failCi: false, autofix: false, autofixEnabled: true, canEdit: true }) }
  read()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const tree = (at: string) => createElement(MemoryRouter, { initialEntries: [at] }, createElement(DesignPage), createElement(Address))
const render = (at = '/design') => act(async () => root.render(tree(at)))
const names = () => [...host.querySelectorAll('[data-testid="design-row"]')].map((r) => r.querySelector('a')!.textContent)
const inHand = () => host.querySelector('h3.text-xl')?.textContent ?? null
const button = (text: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim().startsWith(text)).at(-1)
const press = (b: HTMLElement | undefined | null) => act(async () => b!.click())
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const field = (label: string) => [...document.querySelectorAll('label')].find((l) => l.textContent?.includes(label))!.control as HTMLInputElement

/** Every live control that changes something, by its text. */
const writes = () => [...host.querySelectorAll<HTMLButtonElement>('[data-button-kind]')]
  .filter((el) => !['open', 'quiet', 'bring', 'copy'].includes(el.getAttribute('data-button-kind')!) && !el.disabled).map((el) => el.textContent?.trim())

describe('a viewer', () => {
  const asViewer = (at: string) => {
    mocks.canEdit = false
    mocks.reads['/design/settings'] = got({ threshold: 40, failCi: false, autofix: false, autofixEnabled: true, canEdit: false })
    return render(at)
  }

  it('finds no button the server refuses, and reads once who can help', async () => {
    await render('/design?item=drift')
    expect(writes()).toContain('Check for drift')
    expect(host.querySelector('[data-testid="read-only-line"]')).toBeNull()
    for (const item of ['drift', 'tokens-color', 'token-files', 'contrast']) {
      act(() => root.unmount())
      root = createRoot(host)
      await asViewer(`/design?item=${item}`)
      expect(writes(), item).toEqual([])
      expect(document.querySelector('button[aria-label^="Edit "]'), item).toBeNull()
      expect(host.querySelectorAll('[data-testid="read-only-line"]'), item).toHaveLength(1)
    }
  })
})

describe('designNotSetUp', () => {
  it('is an app with neither a token nor a set', () => {
    expect(designNotSetUp({ tokens: [], sets: [] })).toBe(true)
    expect(designNotSetUp({ tokens: [], sets: DESIGN.sets as never })).toBe(false)
  })
})

describe('the list', () => {
  it('starts with the files to fix, worst first, then the checks, then the design', async () => {
    await render()
    expect(names()).toEqual(['src/basket.tsx', 'src/shop.tsx', 'Drift check', 'Token files', 'Contrast', 'Colour', 'Spacing', 'Components'])
    expect(inHand()).toBe('src/basket.tsx')
    expect(host.querySelector('[data-testid="design-lead-fix-all"]')).not.toBeNull()
    expect(comprehensionProblems(host)).toEqual([])
  })

  it.each(['drift', 'token-files', 'contrast', 'tokens-color', 'tokens-spacing', 'components'])('reads well with %s in hand', async (id) => {
    await render(`/design?item=${id}`)
    expect(address).toBe(`?item=${id}`)
    expect(inHand()).not.toBeNull()
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('uses the findings of the newest scan only', async () => {
    mocks.reads['/design/deviance?limit=200'] = got({ ...STORED, latest: { ...RUN, runId: 'older' } })
    await render()
    expect(names()[0]).toBe('src/top.tsx')
  })

  it('waits for both reads before it opens a row', async () => {
    mocks.reads['/design/deviance?limit=200'] = got(null, { loading: true })
    await render()
    expect(names()).toEqual([])
    mocks.reads['/design/deviance?limit=200'] = got(null, { error: 'No answer' })
    await render()
    expect(inHand()).toBe('src/top.tsx')
  })

  it('shows twelve files, and all of them for a link further down', async () => {
    mocks.reads['/design/deviance?limit=200'] = got({ ...STORED, findings: Array.from({ length: 15 }, (_, i) => finding(`src/f${String(i).padStart(2, '0')}.tsx`, 1)) })
    await render()
    const files = () => names().filter((n) => n?.startsWith('src/')).length
    expect(files()).toBe(12)
    await press(button('Show 3 more files'))
    expect(files()).toBe(15)
    act(() => root.unmount())
    root = createRoot(host)
    await render(`/design?item=${encodeURIComponent('file:src/f14.tsx')}`)
    expect(files()).toBe(15)
    expect(inHand()).toBe('src/f14.tsx')
  })

  it('says so when the link names a file with nothing left to fix', async () => {
    await render('/design?item=file%3Asrc%2Fgone.tsx')
    expect(host.querySelector('[data-testid="design-item-missing"]')?.textContent).toContain('no hard-coded style now')
  })

  it('on a phone opens the list first, and one row at a time', async () => {
    mocks.wide = false
    await render()
    expect(inHand()).toBeNull()
    await press([...host.querySelectorAll<HTMLElement>('[data-testid="design-row"] a')].find((a) => a.textContent === 'Contrast'))
    expect(address).toBe('?item=contrast')
    expect(inHand()).toBe('Contrast')
  })
})

describe('the drift check', () => {
  it('starts once, says it is running, and keeps the button busy', async () => {
    mocks.fetch.mockResolvedValue({ ok: true, data: { ...STORED, latest: { ...RUN, status: 'running' } } })
    mocks.mutate.mockResolvedValue({ ok: true, data: { refresh: { ok: true, reason: null }, run: { ...RUN, runId: 'r2', status: 'running', completedAt: null } } })
    await render('/design?item=drift')
    await press(button('Check for drift') ?? button('Check again'))
    expect(mocks.mutate).toHaveBeenCalledWith('/v1/admin/projects/p1/design/deviance/run', { method: 'POST', body: '{}' })
    expect(host.querySelector('[data-testid="design-running"]')?.textContent).toContain('Scanning your code')
  })

  it('gives the server reason when it could not start', async () => {
    mocks.fetch.mockResolvedValue({ ok: true, data: STORED })
    mocks.mutate.mockResolvedValue({ ok: true, data: { refresh: { ok: false, reason: 'The repo has no token files.' }, run: null } })
    await render('/design?item=drift')
    await press(button('Check for drift') ?? button('Check again'))
    expect(host.textContent).toContain('The scan did not run: The repo has no token files.')
  })
})

describe('token edits', () => {
  const queueInk = async () => {
    await press(document.querySelector<HTMLElement>('button[aria-label="Edit color.ink"]'))
    await type(field('New value for color.ink'), hex('222222'))
    await press(button('Add to queue'))
  }

  it('queues an edit, keeps it on another row, and previews before anything is written', async () => {
    mocks.mutate.mockResolvedValue({ ok: true, data: { dryRun: true, files: [], denied: [], pr: null } })
    await render('/design?item=tokens-color')
    await queueInk()
    expect(mocks.mutate).not.toHaveBeenCalled()
    await press(host.querySelector<HTMLElement>('[data-testid="design-group-checks"] a'))
    expect(host.querySelector('[data-testid="design-queue"]')?.textContent).toContain('1 token edit queued. Your repo has not changed.')
    await press(button('Review and open PR'))
    await press(button('Preview changes'))
    const body = JSON.parse((mocks.mutate.mock.lastCall![1] as { body: string }).body)
    expect(body).toMatchObject({ kind: 'tokens', dryRun: true, edits: [{ path: 'color.ink', value: hex('222222'), set: 'day' }] })
  })

  it('never shows the old set while another one is read, and keeps the queue', async () => {
    await render('/design?item=tokens-color')
    await queueInk()
    mocks.reads['?direction=night'] = got(null, { loading: true })
    await press(button('night'))
    expect(host.querySelector('[data-testid="design-tokens"]')).toBeNull()
    expect(names()).toContain('src/basket.tsx')
    mocks.reads['?direction=night'] = got({ ...DESIGN, shownSet: 'night', tokens: [token('color.ink', 'color', hex('EEEEEE'))] })
    await render('/design?item=tokens-color')
    expect(host.querySelector('[data-testid="design-tokens"]')?.textContent).toContain(hex('EEEEEE'))
    expect(host.querySelector('[data-testid="design-queue"]')?.textContent).toContain('1 token edit queued')
  })

  it('keeps a filter in sight in a set too small to need one', async () => {
    const many = Array.from({ length: 30 }, (_, i) => token(`color.c${i}`, 'color', hex('1A1A1A')))
    mocks.reads['/design'] = got({ ...DESIGN, tokens: many })
    mocks.reads['?direction=night'] = got({ ...DESIGN, shownSet: 'night', tokens: [token('color.ink', 'color', hex('EEEEEE'))] })
    await render('/design?item=tokens-color')
    await type(field('Filter by name'), 'c12')
    expect(host.querySelectorAll('[data-testid="design-tokens"] li')).toHaveLength(1)
    await press(button('night'))
    expect(host.textContent).toContain('No colour token has this name.')
    await type(field('Filter by name'), '')
    expect(host.querySelector('[data-testid="design-tokens"]')?.textContent).toContain('color.ink')
  })

  it('says once why a token cannot be edited', async () => {
    read({ editable: { enabled: false, reason: 'Connect a repo first.', manifestWritable: false, tokenFiles: [] } })
    await render('/design?item=tokens-color')
    expect(document.querySelector('button[aria-label^="Edit "]')).toBeNull()
    expect(host.textContent!.split('Connect a repo first.')).toHaveLength(2)
  })
})

describe('drift rules', () => {
  it('sends only what changed, and keeps it when the drawer is closed', async () => {
    mocks.mutate.mockResolvedValue({ ok: true, data: { dryRun: true, files: [], denied: [], pr: null } })
    await render('/design?item=drift')
    await press(button('See the drift rules'))
    expect(button('Propose rules change')!.disabled).toBe(true)
    await type(document.querySelector<HTMLInputElement>('input[aria-label$="allowed values, comma separated"]')!, 'red')
    await press(document.querySelector<HTMLElement>('[role="dialog"] button[aria-label="Close"]'))
    await press(button('See the drift rules'))
    await press(button('Propose rules change'))
    const body = JSON.parse((mocks.mutate.mock.lastCall![1] as { body: string }).body)
    expect(body).toMatchObject({ dryRun: true, kind: 'rules', rules: { off_token_color: { allowValues: ['red'] } } })
  })
})

describe('the other states', () => {
  it('gives an app without token files one first step, with the reason', async () => {
    read({ state: 'not_connected', reason: 'No GitHub repo is connected.', tokens: [], sets: [], snapshot: null })
    await render()
    expect(host.querySelector('[data-testid="design-first-step"]')).not.toBeNull()
    expect(host.textContent).toContain('No GitHub repo is connected.')
    // Only token files count (recipe-state.ts): a promise that CSS works left an app at "not set up" (2026-12-29).
    expect(host.textContent).toContain('A CSS file alone is not enough.')
    expect(names()).toEqual([])
  })

  it('does not hide a failed read behind "no files yet"', async () => {
    read({ tokens: [], sets: [], snapshot: null, lastError: { at: now, message: 'GitHub did not answer.' }, issues: [{ severity: 'error', code: 'invalid_json', message: 'mushi.recipe.json is not valid JSON' }] })
    await render()
    expect(host.querySelector('[data-testid="design-not-read"]')?.textContent).toContain('GitHub did not answer.')
    expect(host.querySelector('[data-testid="design-not-read"]')?.textContent).toContain('is not valid JSON')
  })

  it('offers a new try when it could not be read', async () => {
    mocks.reads['/design'] = got(null, { error: 'No answer' })
    await render()
    expect(host.textContent).toContain('The design system could not be read')
    await press(button('Retry') ?? button('Try again'))
    expect(mocks.reload).toHaveBeenCalled()
  })

  it('needs an app', async () => {
    mocks.project = null
    await render()
    expect(host.textContent).toContain('No app: see its design system')
  })
})
