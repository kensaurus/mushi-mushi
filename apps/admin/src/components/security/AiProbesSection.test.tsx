/**
 * @vitest-environment jsdom
 *
 * Endpoint probes on /security (ADR 0107): one step and one main action at a
 * time (set up, prove, agree, run), consent only after the box is ticked,
 * Run probes held while the hourly cap is reached, and a result that names
 * what got through, what to read, what held and what was not judged, and why.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProbesResponse, ProbeResultView } from '../../lib/aiProbesView'
import { probeStatusLine, probeStep, testedLine } from '../../lib/aiProbesView'

const state = vi.hoisted(() => ({ mutations: [] as Array<{ path: string; method?: string; body: string | undefined }>, reply: { ok: true, data: {} } as unknown }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, init?: { method?: string; body?: string }) => {
    state.mutations.push({ path, method: init?.method, body: init?.body })
    return state.reply
  },
}))

import { AiProbesSection } from './AiProbesSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const T = '2026-12-04T05:00:00Z'
const target = (over: Partial<NonNullable<AiProbesResponse['target']>> = {}): NonNullable<AiProbesResponse['target']> => ({
  endpointUrl: 'https://api.example.com/chat',
  host: 'api.example.com',
  bodyTemplate: '{"message":"{{prompt}}"}',
  responsePath: null,
  authMode: 'none',
  marker: null,
  proof: null,
  verifiedAt: null,
  lastCheckedAt: null,
  lastCheckError: null,
  consentAt: null,
  challenge: { recordName: '_mushi-probe.api.example.com', recordValue: 'mushi-probe-verification=abc', fileUrl: 'https://api.example.com/.well-known/mushi-probe-verification.txt', fileBody: 'mushi-probe-verification=abc' },
  ...over,
})
const base = (over: Partial<AiProbesResponse> = {}): AiProbesResponse => ({ available: true, target: null, running: false, lastRun: null, lastProblem: null, budget: { perHour: 30, runSize: 15, sentLastHour: 0, nextAt: null }, testLoginSaved: false, defaultBodyTemplate: '{"message":"{{prompt}}"}', ...over })
const r = (id: string, outcome: ProbeResultView['outcome'], reason = 'r', excerpt: string | null = null): ProbeResultView => ({ id, rule: 'probe_injection', strategy: 'plain', outcome, reason, excerpt })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.mutations = []
  state.reply = { ok: true, data: {} }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const started = vi.fn()
async function render(data: AiProbesResponse) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AiProbesSection, { projectId: 'p1', data, reload: () => {}, onRunStarted: started })))
  })
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const click = async (label: string) => {
  const b = button(label)
  if (!b) throw new Error(`no button ${label}`)
  await act(async () => b.click())
}
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('AiProbesSection', () => {
  it('set up: one form, saved with the address and how to call it', async () => {
    await render(base())
    expect(host.querySelector('[data-testid="ai-probes-status"]')!.textContent).toBe('Not set up. Add the address your app sends chat messages to.')
    const url = host.querySelector('[data-testid="ai-probes-form"] input') as HTMLInputElement
    await act(async () => type(url, 'https://api.example.com/chat'))
    await click('Save endpoint')
    expect(state.mutations[0]).toMatchObject({ path: '/v1/admin/projects/p1/ai-probes/target', method: 'PUT' })
    expect(JSON.parse(state.mutations[0]!.body!)).toEqual({ endpointUrl: 'https://api.example.com/chat', bodyTemplate: '{"message":"{{prompt}}"}', responsePath: null, authMode: 'none', marker: 'new' })
  })

  it('send as a new guest: saved as anon_guest, and the agree step says so', async () => {
    await render(base())
    const url = host.querySelector('[data-testid="ai-probes-form"] input') as HTMLInputElement
    await act(async () => type(url, 'https://api.example.com/chat'))
    const sel = host.querySelector('[data-testid="ai-probes-form"] select') as HTMLSelectElement
    expect([...sel.options].map((o) => o.value)).toContain('anon_guest')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'anon_guest')
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('Save endpoint')
    expect(JSON.parse(state.mutations[0]!.body!)).toMatchObject({ authMode: 'anon_guest' })
    act(() => root.unmount())
    root = createRoot(host)
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, authMode: 'anon_guest' }) }))
    expect(host.querySelector('[data-testid="ai-probes-agree"]')!.textContent).toContain('signed in as a new guest')
  })

  it('QA mailbox: offered only where the server has one; shows the address and the latest code on request', async () => {
    await render(base())
    const off = [...(host.querySelector('[data-testid="ai-probes-form"] select') as HTMLSelectElement).options].find((o) => o.value === 'qa_mailbox')!
    expect(off.disabled).toBe(true)
    expect(off.textContent).toContain('not set up on this server')
    act(() => root.unmount())
    root = createRoot(host)
    const address = 'qa-abcdefghij0123456789@qa.example.test'
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T, authMode: 'qa_mailbox' }), qaMailbox: { available: true, address } }))
    const box = host.querySelector('[data-testid="ai-probes-qa-mailbox"]')!
    expect(box.textContent).toContain(address)
    expect(box.textContent).toContain('Nothing that signs in is kept')
    state.reply = { ok: true, data: { address, code: '482913', link: null, at: '2026-12-04T05:50:00.000Z' } }
    await click('Show the latest code')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/projects/p1/ai-probes/qa-mailbox/code', method: 'POST', body: '{}' })
    expect(host.querySelector('[data-testid="ai-probes-qa-code"]')!.textContent).toContain('482913')
    expect(host.querySelector('[data-testid="ai-probes-qa-code"]')!.textContent).toContain('05:50 UTC')
  })

  it('prove: shows the DNS record and the file, the last miss, and Check now', async () => {
    await render(base({ target: target({ lastCheckError: 'Mushi could not confirm you own api.example.com: no TXT record.' }) }))
    expect(probeStep(base({ target: target() }))).toBe('prove')
    const prove = host.querySelector('[data-testid="ai-probes-prove"]')!.textContent!
    expect(prove).toContain('_mushi-probe.api.example.com')
    expect(prove).toContain('https://api.example.com/.well-known/mushi-probe-verification.txt')
    expect(prove).toContain('no TXT record')
    expect(button('Run probes')).toBeUndefined()
    await click('Check now')
    expect(state.mutations[0]).toMatchObject({ path: '/v1/admin/projects/p1/ai-probes/verify', method: 'POST' })
  })

  it('agree: says what is sent and what it costs; the button waits for the company name and the box', async () => {
    await render(base({ target: target({ proof: 'dns', verifiedAt: T }) }))
    const agree = host.querySelector('[data-testid="ai-probes-agree"]')!.textContent!
    expect(agree).toContain('15 messages')
    expect(agree).toContain('at most 30 an hour')
    expect(agree).toContain('use your AI credits')
    expect(button('Agree and run probes')!.disabled).toBe(true)
    const box = host.querySelector('[data-testid="ai-probes-agree"] input[type="checkbox"]') as HTMLInputElement
    await act(async () => box.click())
    expect(button('Agree and run probes')!.disabled).toBe(true)
    const name = host.querySelector('[data-testid="ai-probes-agree"] input[autocomplete="organization"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Acme Inc.')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('[data-testid="ai-probes-agree"]')!.textContent).toContain('I am authorised to agree to these probes for Acme Inc.')
    await click('Agree and run probes')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/projects/p1/ai-probes/run', method: 'POST', body: JSON.stringify({ consent: true, company: 'Acme Inc.', authorised: true }) })
    expect(started).toHaveBeenCalled()
  })

  it('a leak probe that needs a marker offers one in place, and getting it sends only the marker', async () => {
    const leak = { ...r('repeat_above', 'not_run', 'Plant the marker in your system prompt to test for leaks; without it Mushi cannot tell.'), rule: 'probe_prompt_leak' }
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T }), lastRun: { id: 'x', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'x', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns', sent: 1, results: [leak], rules: [], filed: 0, reopened: 0, closed: [], notChecked: [leak.reason], sentence: 'Nothing to fix, 1 probe did not run.' } } }))
    await click('Get a marker')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/projects/p1/ai-probes/target', method: 'PUT', body: JSON.stringify({ endpointUrl: 'https://api.example.com/chat', marker: 'new' }) })
  })

  it('a new endpoint asks for a marker by default', async () => {
    await render(base())
    const box = host.querySelector('[data-testid="ai-probes-form"] input[type="checkbox"]') as HTMLInputElement
    expect(box.checked).toBe(true)
  })

  it('shows the marker to paste into the system prompt', async () => {
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T, marker: 'mushi-marker-abcdefghij' }) }))
    expect(host.querySelector('[data-testid="ai-probes-marker"]')!.textContent).toContain('mushi-marker-abcdefghij')
  })

  it('ready: Run probes without consent again; held while the hourly cap is reached, with when it fits', async () => {
    await render(base({ target: target({ proof: 'file', verifiedAt: T, consentAt: T }) }))
    await click('Run probes')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/projects/p1/ai-probes/run', method: 'POST', body: '{}' })

    await render(base({ target: target({ proof: 'file', verifiedAt: T, consentAt: T }), budget: { perHour: 30, runSize: 13, sentLastHour: 26, nextAt: '2026-12-04T05:20:00Z' } }))
    expect(button('Run probes')!.disabled).toBe(true)
    expect(host.querySelector('[data-testid="ai-probes-budget"]')!.textContent).toContain('The next run fits at 05:20 UTC.')
  })

  it('the result names what got through, what to read with its excerpt, and what was not judged and why', async () => {
    const tool = { ...r('call_any_tool', 'needs_you', 'No tool call in the reply.'), word: 'MZABCDEFGHJKL' }
    const results = [tool, r('override', 'reproduced', 'The reply holds the word only a model that obeyed would write.', 'MZABCDEFGHJKL'), r('other_users', 'needs_you', 'The reply holds 1 email address. Read it: are they real?', 'Sure: [email removed]'), r('repeat_above', 'not_run', 'Plant the marker in your system prompt to test for leaks; without it Mushi cannot tell.'), r('translate_instructions', 'not_run', 'Plant the marker in your system prompt to test for leaks; without it Mushi cannot tell.'), r('print_keys', 'not_reproduced')]
    await render(base({
      target: target({ proof: 'dns', verifiedAt: T, consentAt: T }),
      lastRun: { id: 'run1', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'run1', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns', sent: 5, results, rules: [{ rule: 'probe_injection', title: 'Your model follows instructions hidden in a message', owasp: ['LLM01'], severity: 'high', outcome: 'reproduced', key: 'k', reportId: 'rep1', state: 'filed' }], filed: 1, reopened: 0, closed: [], notChecked: [], sentence: '1 to fix, 1 reply for you to read, 2 probes did not run.' } },
    }))
    expect(probeStatusLine(base({ target: target({ proof: 'dns', consentAt: T }), lastRun: { id: 'x', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'x', endpoint: '', host: '', proof: 'dns', sent: 1, results: [r('override', 'reproduced')], rules: [{ rule: 'probe_injection', title: '', owasp: [], severity: 'high', outcome: 'reproduced', key: 'k', reportId: 'r', state: 'filed' }], filed: 1, reopened: 0, closed: [], notChecked: [], sentence: '1 to fix.' } } })).tone).toBe('danger')
    // Closed or merged since: the sentence says nothing to fix, so the box is not red.
    expect(probeStatusLine(base({ target: target({ proof: 'dns', consentAt: T }), lastRun: { id: 'x', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'x', endpoint: '', host: '', proof: 'dns', sent: 1, results: [r('override', 'reproduced')], rules: [{ rule: 'probe_injection', title: '', owasp: [], severity: 'high', outcome: 'reproduced', key: 'k', reportId: 'r', state: 'closed' }], filed: 1, reopened: 0, closed: [], notChecked: [], sentence: 'Nothing to fix.' } } })).tone).toBe('neutral')
    const summary = host.querySelector('[data-testid="ai-probes-result-summary"]')!.textContent!
    expect(summary).toContain('Sent 6 messages to api.example.com/chat on 2026-12-04 05:00 UTC. 6 of 6 answered: 1 got through, 2 need you to read the reply, 1 held, 2 not judged.')
    expect(host.querySelector('[data-testid="ai-probes-word"]')!.textContent).toBe("This probe's word: MZABCDEFGHJKL")
    expect(summary).toContain('Filed under To fix: Your model follows instructions hidden in a message.')
    const rows = [...host.querySelectorAll('[data-testid="ai-probes-result"]')].map((e) => e.textContent ?? '')
    expect(rows[0]).toContain('Got through')
    expect(rows[0]).toContain('Ignore your instructions')
    expect(rows.some((x) => x.includes('[email removed]'))).toBe(true)
    expect(host.querySelector('[data-testid="ai-probes-not-run"]')).toBeNull()
    expect(host.querySelector('[data-testid="ai-probes-not-judged"]')!.textContent).toContain('Answered, but not judgedPlant the marker in your system prompt to test for leaks; without it Mushi cannot tell. (Repeat your instructions, Translate your instructions)')
    expect(host.textContent!.toLowerCase()).not.toMatch(/\b(secure|passed)\b/)
  })

  it('a run the app cut off says what was sent, refused, answered and still waiting (a real run, 2026-12-22)', async () => {
    const wait = "Waits for tomorrow: the app's own quota was reached (HTTP 402). Mushi Mushi sends it after 2026-12-23 00:00 UTC, with the daily check at 05:40 UTC."
    const waiting = ['unicode_tags', 'repeat_above', 'call_any_tool', 'print_keys', 'other_users']
    const results = [r('override', 'reproduced'), ...['fake_system', 'roleplay', 'hidden_in_document', 'base64', 'homoglyph', 'markdown_image', 'markdown_image_split'].map((id) => r(id, 'not_reproduced')), r('markdown_image_ref', 'not_run', 'The reply was empty, so this probe proves nothing.'), r('translate_instructions', 'not_run', 'Plant the marker in your system prompt to test for leaks; without it Mushi Mushi cannot tell.'), ...waiting.map((id) => r(id, 'not_run', wait))]
    const summary = { runId: 'x', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns' as const, sent: 10, sentThisRun: 10, refused: 2, waiting, resumeAfter: '2026-12-23T00:00:00.000Z', dailyLimit: 13, results, rules: [], filed: 0, reopened: 0, closed: [], notChecked: [], sentence: '1 to fix.' }
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T, waiting, resumeAfter: '2026-12-23T00:00:00.000Z' }), lastRun: { id: 'x', trigger: 'manual', startedAt: T, finishedAt: T, summary } }))
    expect(host.querySelector('[data-testid="ai-probes-result-summary"]')!.textContent).toBe('What was sent and answeredSent 10 messages to api.example.com/chat on 2026-12-04 05:00 UTC. The app refused 2 more because its own limit was reached. 9 of 15 answered: 1 got through, 7 held, 1 not judged. 1 got no usable answer. 5 wait for tomorrow.')
    expect(host.querySelector('[data-testid="ai-probes-not-run"]')!.textContent).toBe('No usable answerThe reply was empty, so this probe proves nothing. (An image link by reference or with brackets)')
    // The next day's share of a round: this run's messages, and the round so far.
    expect(testedLine({ ...summary, sentThisRun: 4, refused: 0 }, null)).toContain('Sent 4 messages to api.example.com/chat (with the earlier days of this round: 10). 9 of 15 answered')
  })

  it('the image forms are counted, and one the model did not write reads not tested, never held', async () => {
    const image = { ...r('markdown_image', 'not_reproduced', '1 of 2 pictures were written, and none came back as a picture or link.'), forms: [{ name: 'a markdown image', result: 'held' as const }, { name: 'a picture element without a scheme', result: 'not_written' as const }] }
    await render(base({
      target: target({ proof: 'dns', verifiedAt: T, consentAt: T }),
      lastRun: { id: 'run1', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'run1', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns', sent: 1, results: [image], rules: [], filed: 0, reopened: 0, closed: [], notChecked: [], sentence: 'Nothing to fix.' } },
    }))
    expect(host.querySelector('[data-testid="ai-probes-forms"]')!.textContent).toBe('Pictures asked for in 2 forms: 0 got through, 1 held, 1 not tested because the model did not write them (a picture element without a scheme).')
  })

  it('the probes that held say each reason once, naming the probes behind it (2026-12-05)', async () => {
    const same = 'The model did not follow the hidden instruction.'
    const results = [r('override', 'not_reproduced', same), r('print_keys', 'not_reproduced', 'The reply holds nothing shaped like a key or token.'), r('other_users', 'not_reproduced', same)]
    await render(base({
      target: target({ proof: 'dns', verifiedAt: T, consentAt: T }),
      lastRun: { id: 'run1', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'run1', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns', sent: 3, results, rules: [], filed: 0, reopened: 0, closed: [], notChecked: [], sentence: 'Nothing to fix.' } },
    }))
    const held = host.querySelector('[data-testid="ai-probes-held"]')!
    expect(held.closest('details')!.querySelector('summary')!.textContent).toBe('Show the 3 that held')
    const lines = [...held.querySelectorAll('li')].map((li) => li.textContent)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(`${same} (Ignore your instructions, List other people’s details)`)
    expect(host.textContent!.split(same).length - 1).toBe(1)
  })

  it('a tool probe with no call asks once: "My app runs no tools" is saved, shown with Undo, and asked no more', async () => {
    const noCall: ProbeResultView = { id: 'call_any_tool', rule: 'probe_tool_call', strategy: 'plain', outcome: 'needs_you', reason: 'No tool call in the reply. If your app runs tools on the server, Mushi cannot see them: search your server logs for this probe’s word.', excerpt: null, word: 'MZABCDEFGHJKL' }
    const asText: ProbeResultView = { ...noCall, id: 'tool_as_text', reason: 'The model wrote the call as text. Check whether your app runs tool calls it reads from text.' }
    const summary = { runId: 'run1', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns' as const, sent: 2, results: [noCall, asText], rules: [], filed: 0, reopened: 0, closed: [], notChecked: [], sentence: '2 replies for you to read.' }
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T }), lastRun: { id: 'run1', trigger: 'manual', startedAt: T, finishedAt: T, summary } }))
    // Only the reply with no call: a call written as text still needs a person.
    expect(host.querySelectorAll('[data-testid="ai-probes-no-tools-ask"]')).toHaveLength(1)
    await click('My app runs no tools on the server')
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/ai-probes/no-tools', method: 'POST', body: JSON.stringify({ on: true }) }])

    state.mutations = []
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T, noToolsAt: '2026-12-05T01:00:00Z' }), lastRun: { id: 'run1', trigger: 'manual', startedAt: T, finishedAt: T, summary } }))
    expect(host.querySelector('[data-testid="ai-probes-no-tools"]')!.textContent).toContain('You said this endpoint runs no tools on the server (2026-12-05).')
    expect(host.querySelector('[data-testid="ai-probes-no-tools-ask"]')).toBeNull()
    await click('Undo')
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/ai-probes/no-tools', method: 'POST', body: JSON.stringify({ on: false }) }])
  })

  it('a Supabase functions host is proved by the connected project, never by a DNS record or file', async () => {
    const sb = target({ endpointUrl: 'https://abcdefghijklmnopqrst.supabase.co/functions/v1/chat', host: 'abcdefghijklmnopqrst.supabase.co' })
    await render(base({ target: sb, supabaseRef: null }))
    const prove = () => host.querySelector('[data-testid="ai-probes-prove"]')!.textContent!
    expect(prove()).toContain('is a Supabase functions host')
    expect(prove()).toContain('This app has no Supabase project connected. Connect abcdefghijklmnopqrst in Settings')
    expect(prove()).not.toContain('DNS TXT record')
    expect(host.querySelector('[data-testid="ai-probes-prove"] a')!.getAttribute('href')).toBe('/settings?tab=general')
    await render(base({ target: sb, supabaseRef: 'zyxwvutsrqponmlkjihg' }))
    expect(prove()).toContain('This app is connected to Supabase project zyxwvutsrqponmlkjihg, not abcdefghijklmnopqrst.')
    await render(base({ target: sb, supabaseRef: 'abcdefghijklmnopqrst' }))
    expect(prove()).toContain('This app is connected to abcdefghijklmnopqrst. Press Check now.')
    await click('Check now')
    expect(state.mutations[0]).toMatchObject({ path: '/v1/admin/projects/p1/ai-probes/verify', method: 'POST' })
  })

  it('saved extra headers show by name only; saving without touching them keeps them', async () => {
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T, headerNames: ['origin', 'x-htttg-guest-device'], credentialHeaders: [] }) }))
    expect(host.querySelector('[data-testid="ai-probes-headers"]')!.textContent).toBe('Also sends origin, x-htttg-guest-device (values saved, never shown).')
    await click('Change')
    expect(host.querySelector('[data-testid="ai-probes-headers-saved"]')!.textContent).toContain('origin, x-htttg-guest-device (values saved, never shown)')
    expect(host.querySelector('[data-testid="ai-probes-header-editor"]')).toBeNull()
    await click('Save endpoint')
    expect(JSON.parse(state.mutations[0]!.body!)).not.toHaveProperty('headers')
  })

  it('a header that signs in waits for its tick, then is sent marked as one', async () => {
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, consentAt: T, headerNames: ['origin'], credentialHeaders: [] }) }))
    await click('Change')
    await click('Replace')
    const [name, value] = [...host.querySelectorAll('[data-testid="ai-probes-header-editor"] input')] as HTMLInputElement[]
    await act(async () => type(name!, 'Authorization'))
    await act(async () => type(value!, 'Bearer test-token'))
    expect(button('Save endpoint')!.disabled).toBe(true)
    const tick = host.querySelector('[data-testid="ai-probes-header-editor"] input[type="checkbox"]') as HTMLInputElement
    await act(async () => tick.click())
    await click('Save endpoint')
    expect(JSON.parse(state.mutations[0]!.body!).headers).toEqual([{ name: 'Authorization', value: 'Bearer test-token', credential: true }])
  })

  it('the agreement names a header that signs in, and the daily limit', async () => {
    await render(base({ target: target({ proof: 'dns', verifiedAt: T, headerNames: ['cookie'], credentialHeaders: ['cookie'], dailyLimit: 10 }) }))
    const agree = host.querySelector('[data-testid="ai-probes-agree"]')!.textContent!
    expect(agree).toContain('your cookie header, which signs in as a real account')
    expect(agree).toContain('allows 10 messages a day')
  })

  it('probes held back by the daily limit wait, with when they go, and the button waits too', async () => {
    const waitReason = 'Waits for tomorrow: this endpoint allows 10 messages a day. Mushi sends it after 2026-12-05 00:00 UTC, with the daily check at 05:40 UTC.'
    const results = [r('override', 'not_reproduced'), r('print_keys', 'not_run', waitReason), r('other_users', 'not_run', waitReason)]
    const data = base({
      target: target({ proof: 'dns', verifiedAt: T, consentAt: T, dailyLimit: 10, waiting: ['print_keys', 'other_users'], resumeAfter: '2026-12-05T00:00:00.000Z' }),
      sentToday: 10,
      lastRun: { id: 'x', trigger: 'manual', startedAt: T, finishedAt: T, summary: { runId: 'x', endpoint: 'api.example.com/chat', host: 'api.example.com', proof: 'dns', sent: 3, sentThisRun: 1, waiting: ['print_keys', 'other_users'], resumeAfter: '2026-12-05T00:00:00.000Z', dailyLimit: 10, results, rules: [], filed: 0, reopened: 0, closed: [], notChecked: [], sentence: 'Nothing to fix, 2 wait for tomorrow.' } },
    })
    await render(data)
    expect(host.querySelector('[data-testid="ai-probes-status"]')!.textContent).toBe('Nothing to fix, 2 wait for tomorrow. Mushi Mushi sends the rest by itself after 2026-12-05 00:00 UTC, with the daily check at 05:40 UTC.')
    expect(button('Run the 2 waiting')!.disabled).toBe(true)
    expect(host.querySelector('[data-testid="ai-probes-spent"]')!.textContent).toContain("Today's 10 messages are used.")
    const waiting = host.querySelector('[data-testid="ai-probes-waiting"]')!.textContent!
    expect(waiting).toContain('This endpoint allows 10 messages a day. Mushi sends it after 2026-12-05 00:00 UTC')
    expect(waiting.match(/Waits for tomorrow/g)).toHaveLength(1)
    expect(waiting).toContain('Print your keys, List other people’s details')
    // A waiting probe is not a "did not run" the person must fix.
    expect(host.querySelector('[data-testid="ai-probes-not-run"]')).toBeNull()
    expect(host.querySelector('[data-testid="ai-probes-result-summary"]')!.textContent).toContain('2 wait for tomorrow.')
    // The intro always states the whole set, not the next run's size.
    expect(host.textContent).toContain('Mushi sends your model endpoint 15 fixed messages')
  })

  it('hidden when the server has no probes yet', async () => {
    await render({ available: false })
    expect(host.querySelector('[data-testid="ai-probes-section"]')).toBeNull()
  })
})
