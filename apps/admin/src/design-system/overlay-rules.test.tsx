/**
 * @vitest-environment jsdom
 *
 * Header overlays are one primitive set (owner 2026-12-06): one plain surface with no box inside
 * it, no scroll inside it, mono only for code, popovers at most 360 px wide, Esc closes and focus
 * goes back to the trigger. lib/overlayRules.ts checks a rendered panel; each overlay has a case.
 */
import { describe, expect, it } from 'vitest'
import { overlayProblems } from '../lib/overlayRules'

const html = (s: string) => {
  const el = document.createElement('div')
  el.innerHTML = s
  return el.firstElementChild as Element
}

describe('overlay rules checker', () => {
  it('flags a wide panel, a box inside it, a scroll inside it and mono outside code', () => {
    const panel = html(
      '<div class="w-[28rem]"><div class="rounded-md border p-2"><div class="max-h-40 overflow-y-auto"><span class="font-mono">1.0.0</span><code class="font-mono">x</code></div></div></div>',
    )
    expect(overlayProblems(panel)).toEqual([
      'panel: 448px wide (max 360)',
      'box inside the panel: div "1.0.0x"',
      'scroll inside the panel: div "1.0.0x"',
      'mono outside code: span "1.0.0"',
    ])
  })

  it('flags a control a thumb cannot hit on a phone (under 40 px), but not one inside a menu', () => {
    expect(overlayProblems(html('<div class="w-80"><a href="/x">Open</a><button class="min-h-9 max-sm:min-h-10">Ok</button><ul role="menu"><button>Hide</button></ul></div>'))).toEqual([
      'small tap target on a phone: a "Open"',
    ])
  })

  it('passes a plain panel; a one-side rule is a divider, a field keeps its outline', () => {
    expect(overlayProblems(html('<div class="w-[22.5rem]"><p class="border-t">Admin</p><input class="rounded-sm border max-sm:min-h-10" /></div>'))).toEqual([])
  })
})
