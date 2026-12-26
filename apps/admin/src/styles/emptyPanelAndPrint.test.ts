/**
 * @vitest-environment jsdom
 *
 * Two rules of styles/components.css that only show in rare states (console walk, 2026-12-25):
 *  - Help & support opened with an empty white box: its panel held only a status line with nothing to
 *    say, and the rule that hides an empty panel looked for a panel with no children at all.
 *  - On paper the address after a link lay over the words beside it: that ::after is the link's tap
 *    area on screen (absolute), and one-line rows have no room for an address.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(__dirname, 'components.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const print = css.slice(css.indexOf('@media print'))

/** The page's one element with `data-it`, for `matches`. */
function it$(html: string): Element {
  document.body.innerHTML = html
  return document.querySelector('[data-it]')!
}

describe('a panel with nothing to show', () => {
  const selector = /(\.panel-group:not\([^{]*)\{\s*display: none;/.exec(css)?.[1]?.trim() ?? ''

  it('is hidden when it is empty, or holds only a status line with nothing to say', () => {
    expect(it$('<div data-it class="panel-group"></div>').matches(selector)).toBe(true)
    expect(it$('<div data-it class="panel-group"><div data-page-posture=""><div></div><div></div></div></div>').matches(selector)).toBe(true)
  })

  it('stays when the status line says something, or anything else is in it', () => {
    expect(it$('<div data-it class="panel-group"><div data-page-posture=""><div></div><div><p>2 open</p></div></div></div>').matches(selector)).toBe(false)
    expect(it$('<div data-it class="panel-group"><div data-page-posture=""><div></div></div><section>Bugs</section></div>').matches(selector)).toBe(false)
  })
})

describe('on paper', () => {
  it('leaves out the bar over the page, not a heading inside it', () => {
    const hidden = /([^{}]*)\{\s*display: none !important;/.exec(print)?.[1]?.trim() ?? ''
    expect(it$('<div><header data-it></header><main></main></div>').matches(hidden)).toBe(true)
    expect(it$('<main><section><header data-it></header></section></main>').matches(hidden)).toBe(false)
  })

  it('writes an address only after a link in a sentence, in its own room', () => {
    const [, link = '', body = ''] = /([^{}]*)::after \{([^}]*attr\(href\)[^}]*)\}/.exec(print) ?? []
    expect(it$('<main><p>See <a data-it href="https://example.test/a">the run</a>.</p></main>').matches(link.trim())).toBe(true)
    expect(it$('<main><div><a data-it href="https://example.test/a">PR 1</a><span>3 weeks</span></div></main>').matches(link.trim())).toBe(false)
    for (const rule of ['position: static', 'width: auto', 'height: auto', 'transform: none']) expect(body).toContain(rule)
  })
})
