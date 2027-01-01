/**
 * The phone's frame (ADR 0158), measured in the page at 390 and at 360: sections touch the edges of the
 * screen, words start 16 px from it, and little stands above the first of them. Runs in the browser; nothing
 * from outside the function.
 *
 * What may be wider or have a box of its own: a table, code, a chart, a picture, a field, a button, a chip,
 * and whatever says so with `data-keep-frame`.
 */

/**
 * @returns {{ top: number, views: boolean, line: number, left: number | null, right: number | null, topWho: string | null, leftWho: string | null, rightWho: string | null, boxes: string[], short: string[], deep: string[], atInset: boolean } | null}
 * @internal Exported for its test.
 */
export function phoneFrame() {
  const main = document.querySelector('#main-content')
  if (!main) return null
  const width = document.documentElement.clientWidth
  const bar = document.querySelector('[data-phone-bar]')?.getBoundingClientRect()
  const views = [...document.querySelectorAll('[data-phone-views]')].map((el) => el.getBoundingClientRect()).find((r) => r.height > 0)
  const above = Math.max(views?.bottom ?? 0, bar?.bottom ?? 0)
  const own = 'table, pre, code, svg, canvas, img, [role="img"], video, iframe, button, input, select, textarea, [data-keep-frame], [role="dialog"], [role="tablist"], [role="radiogroup"], [data-phone-views], .sr-only'
  const seen = (el) => el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })
  // One line cut with "…", or words only a screen reader gets.
  const cut = (el) => { for (let p = el; p && p !== main; p = p.parentElement) { const s = getComputedStyle(p); if (s.textOverflow === 'ellipsis' && s.overflowX !== 'visible' || s.clipPath === 'inset(50%)') return true } return false }
  const name = (el) => {
    const role = el.getAttribute('role')
    const id = el.dataset.testid
    return `${el.tagName.toLowerCase()}${role ? `[role=${role}]` : ''}${id ? `[${id}]` : ''} "${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}"`
  }

  // Where words start and end. A line in a sideways strip is measured by the strip.
  const strips = [...main.querySelectorAll('*')].filter((el) => /auto|scroll/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientHeight < 200)
  let left = null
  let top = null
  let leftWho = null
  let topWho = null
  const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement
    if (!n.data.trim() || el.closest('[aria-hidden="true"], .sr-only, [data-phone-views], table, pre') || strips.some((s) => s.contains(el)) || !seen(el) || cut(el)) continue
    const range = document.createRange()
    range.selectNodeContents(n)
    const r = range.getClientRects()[0]
    if (!r || r.width < 2 || r.bottom <= above) continue
    if (getComputedStyle(el).textAlign !== 'center' && (left === null || r.left < left)) {
      left = r.left
      leftWho = name(el)
    }
    if (top === null || r.top < top) {
      top = r.top
      topWho = name(el)
    }
  }

  // A block that starts at the screen's edge ends at the other one.
  const short = []
  for (const el of main.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (Math.abs(r.left) > 1 || r.width < width * 0.6 || r.height < 20 || r.right > width - 2 || el.closest(own) || !seen(el)) continue
    if (parseFloat(getComputedStyle(el).borderTopWidth) > 0 || getComputedStyle(el).backgroundColor !== getComputedStyle(el.parentElement).backgroundColor) short.push(name(el))
  }

  // The room on the right: of the blocks that start where the words do, the widest. Words with something beside
  // them on the same line (a button at the right edge) end where that ends, so the room is what is left after it.
  const lineEnd = (el, r) => {
    let end = r.right
    let who = el
    for (const next of el.parentElement.children) {
      const n = next.getBoundingClientRect()
      const drawn = next.textContent.trim() || next.matches('svg, img, input, select') || next.querySelector('svg, img, input, select')
      if (next !== el && drawn && n.width > 1 && n.left >= r.right - 1 && n.top < r.bottom - 1 && n.bottom > r.top + 1 && seen(next) && n.right > end) {
        end = n.right
        who = next
      }
    }
    return { end, who }
  }
  let right = null
  let rightWho = null
  if (left !== null) {
    for (const el of main.querySelectorAll('*')) {
      const r = el.getBoundingClientRect()
      if (Math.abs(r.left - left) > 1 || r.width < width / 2 || el.closest(own) || strips.some((s) => s === el || s.contains(el)) || !seen(el) || cut(el.parentElement)) continue
      // What stands beside it may reach past the words' margin; that is no empty room.
      const room = width - r.right
      const beside = lineEnd(el, r)
      const got = Math.max(Math.min(room, 16), width - beside.end)
      if (right === null || got < right) {
        right = got
        rightWho = name(beside.who)
      }
    }
  }

  // A box inside a margin: an edge down both sides of a block that is most of the screen wide.
  const boxes = []
  for (const el of main.querySelectorAll('*')) {
    if (el.closest(own) || !seen(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width < width * 0.6 || r.height < 40) continue
    const s = getComputedStyle(el)
    const edge = (side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none' && !/, 0\)$|transparent/.test(s[`border${side}Color`])
    if (edge('Left') && edge('Right') && r.left > -1 && r.right < width + 1) boxes.push(name(el))
  }

  // Each section on its own: its first mark, word or control stands at the 16 px too.
  const SECTION = '.layout-section, .card-flat, .panel, .page-block, .notice'
  const deep = []
  let atInset = false
  for (const el of main.querySelectorAll(SECTION)) {
    if (el.parentElement.closest(SECTION) || el.closest('[data-keep-frame], [role="dialog"]') || !seen(el)) continue
    const box = el.getBoundingClientRect()
    if (box.width < width * 0.6 || box.height < 20) continue
    let at = Infinity
    for (const c of [el, ...el.querySelectorAll('*')]) {
      const words = [...c.childNodes].some((n) => n.nodeType === 3 && n.data.trim())
      if (!words && !c.matches('svg, img, input, select, textarea, button') && !(c.childElementCount === 0 && c.getBoundingClientRect().width > 3)) continue
      // A mark that beats grows past its place for a moment.
      if (c.closest('.sr-only') || !seen(c) || c.getAnimations().length || c.parentElement.getAnimations().length) continue
      let x = c.getBoundingClientRect().left
      // A row that is a button from edge to edge is measured by its words.
      const row = c.getBoundingClientRect().width > width * 0.6
      if (row && !words) continue
      if (words && (row || !c.matches('button, a, input'))) {
        const range = document.createRange()
        range.selectNodeContents(c)
        x = range.getClientRects()[0]?.left ?? Infinity
        // A sign with a letter in it ("!") starts where the sign does.
        if (c.getBoundingClientRect().width <= 28) x = Math.min(x, c.getBoundingClientRect().left)
      }
      if (c.getBoundingClientRect().width > 1) at = Math.min(at, x)
    }
    if (Math.abs(at - 16) <= 2) atInset = true
    else if (at !== Infinity) deep.push(`${Math.round(at)} px: ${name(el)}`)
  }

  // The first section's own edge, not its first word: the words keep their room inside it.
  const first = [...main.querySelectorAll('*')].find((el) => {
    const r = el.getBoundingClientRect()
    return r.top >= above - 1 && r.width > width / 2 && r.height > 8 && el.textContent.trim() && !el.closest('[data-phone-views], .sr-only') && seen(el)
  })
  const round = (v) => (v === null || v === undefined ? null : Math.round(v))
  if (first) topWho = name(first)
  // The way of a bug over the page (ADR 0176): navigation like the views, so its height is counted apart.
  const line = Math.ceil(document.querySelector('[data-testid="step-line-band"]')?.getBoundingClientRect().height ?? 0)
  return { top: round(first?.getBoundingClientRect().top ?? top), views: Boolean(views), line, left: round(left), right: round(right), topWho, leftWho, rightWho, boxes, short, deep, atInset }
}

/** Widths of the phone page, so a later read can see whether layout has stopped changing. */
function phoneWidths() {
  const main = document.querySelector('#main-content')
  if (!main) return ''
  const w = (el) => Math.round(el.getBoundingClientRect().width)
  return `${document.documentElement.clientWidth}:${[main, ...main.querySelectorAll('*')].map(w).join(',')}`
}

/**
 * Read the phone frame once those widths have stayed the same.
 * The check's clock is paused, so a resize observer may not run until a frame is drawn:
 * a 1 px screenshot draws one. `yieldTurn` then lets React and timers run. Not a fixed wait.
 */
export async function readSettledPhoneFrame(page, yieldTurn = async () => {}) {
  let prev = null
  for (let i = 0; i < 24; i++) {
    await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1, height: 1 } })
    await yieldTurn()
    const next = await page.evaluate(phoneWidths)
    if (prev !== null && next === prev) return page.evaluate(phoneFrame)
    prev = next
  }
  return page.evaluate(phoneFrame)
}

/**
 * A page's views stay in reach while it scrolls (ADR 0158): nothing slides over them, and they do not leave.
 * Goes down the page in half screens and asks what lies on top of them. Layout answers at once, so it needs no
 * frame of the (stopped) clock.
 * @returns {string | null} what is wrong, in words
 */
export function phoneViewsHidden() {
  const main = document.querySelector('#main-content')
  const views = [...(main?.querySelectorAll('[data-phone-views]') ?? [])].find((el) => el.getBoundingClientRect().height > 0)
  if (!views) return null
  const line = views.closest('[data-phone-line]') ?? views
  const from = main.scrollTop
  const most = main.scrollHeight - main.clientHeight
  const step = Math.max(main.clientHeight / 2, most / 24)
  const at = (y) => {
    main.scrollTo({ top: y, behavior: 'instant' })
    const r = views.getBoundingClientRect()
    const low = main.getBoundingClientRect()
    if (r.bottom < low.top + r.height - 2 || r.top > low.bottom) return `the views leave the screen ${Math.round(y)} px down`
    for (const fx of [0.05, 0.3, 0.5, 0.7, 0.95]) {
      for (const py of [r.top + 5, (r.top + r.bottom) / 2, r.bottom - 5]) {
        const on = document.elementFromPoint(r.left + r.width * fx, py)
        if (!on || line.contains(on) || on.contains(line)) continue
        const bar = on.closest('[data-testid], [role="region"]') ?? on
        return `${bar.tagName.toLowerCase()}${bar.dataset.testid ? `[${bar.dataset.testid}]` : ''} "${bar.textContent.trim().replace(/\s+/g, ' ').slice(0, 30)}" covers the views ${Math.round(y)} px down`
      }
    }
    return null
  }
  let found = null
  for (let y = 0; !found && y < most + step; y += step) found = at(Math.min(y, most))
  main.scrollTo({ top: from, behavior: 'instant' })
  return found
}

/** Room above the first section: the line (48 + its rule), its views (44 + a rule), and one 8 px band. */
const PHONE_TOP = { plain: 58, views: 102 }
/** The way of a bug (ADR 0176) may take two rows of 32 px with their room, never a third. */
const PHONE_LINE = 76
/** Words start and end this far from the edge. */
const PHONE_INSET = 16

/** What is wrong with one page's frame, in words. Empty when nothing is. */
export function phoneFrameProblems(frame) {
  if (!frame) return ['the page has no main part']
  const out = []
  if (frame.line > PHONE_LINE) out.push(`the line with the way of a bug is ${frame.line} px high (at most ${PHONE_LINE}, two rows)`)
  const most = (frame.views ? PHONE_TOP.views : PHONE_TOP.plain) + Math.min(frame.line, PHONE_LINE)
  const named = (who) => (who ? `: ${who}` : '')
  if (frame.top !== null && frame.top > most) out.push(`the content starts ${frame.top} px down (at most ${most}${frame.views ? ' with views' : ''})${named(frame.topWho)}`)
  // Words may stand behind a mark: then the mark is at the 16 px.
  if (frame.left !== null && (frame.left < PHONE_INSET - 1 || (frame.left > PHONE_INSET + 1 && !frame.atInset))) out.push(`words start ${frame.left} px from the left edge (${PHONE_INSET})${named(frame.leftWho)}`)
  if (frame.right !== null && Math.abs(frame.right - PHONE_INSET) > 1) out.push(`${frame.right} px are left on the right (${PHONE_INSET})${named(frame.rightWho)}`)
  if (frame.boxes.length) out.push(`${frame.boxes.length} box${frame.boxes.length === 1 ? '' : 'es'} inside a margin: ${frame.boxes.slice(0, 3).join('; ')}`)
  if (frame.short.length) out.push(`stops before the right edge: ${frame.short.slice(0, 3).join('; ')}`)
  if (frame.deep.length) out.push(`a section starts off the ${PHONE_INSET} px: ${frame.deep.slice(0, 4).join('; ')}`)
  return out
}

const FRAME_PAGE = (body) => `<style>*{box-sizing:border-box;margin:0}body{font:14px/20px sans-serif}main{height:600px}section{padding:12px 16px;border-top:1px solid #ccc}</style><div data-phone-bar style="height:49px"></div><main id="main-content">${body}</main>`
const SECTION = '<section class="panel">Words that start sixteen pixels in and run on for a line or two on a phone.</section>'
/** Words on the left and what stands at the end of their line. */
const LINE = (button, style = '') => `<section class="panel" style="display:flex;justify-content:space-between;${style}"><p style="margin:0;width:62%">Words that take more than half of the screen.</p>${button}</section>`
/** What the rule must say: the frame as it should be, then one fault each. [html, a word of the finding or null] */
const FRAME_CASES = [
  [SECTION, null],
  [`<div style="height:20px"></div>${SECTION}`, 'px down'],
  // The way of a bug: two rows are allowed for, a third is not, and nothing else gets its room.
  [`<div data-testid="step-line-band" style="height:74px"></div>${SECTION}`, null],
  [`<div data-testid="step-line-band" style="height:107px"></div>${SECTION}`, '107 px high'],
  [`<div data-testid="step-line-band" style="height:74px"></div><div style="height:20px"></div>${SECTION}`, 'px down'],
  [`<div style="padding:0 8px">${SECTION}</div>`, 'words start 24 px'],
  [SECTION.replace('class="panel"', 'class="panel" style="padding-right:40px"').replace('Words that', '<p style="margin:0">Words that').replace('phone.', 'phone.</p>'), 'left on the right'],
  // Words and a button on one line: the button's end counts. Without it, or with room after it, the room is empty.
  [LINE('<button>Fix</button>'), null],
  [LINE(''), 'left on the right'],
  [LINE('<span style="width:60px"></span>'), 'left on the right'],
  [LINE('<button>Fix</button>', 'padding-right:40px'), '40 px are left on the right'],
  [SECTION.replace('class="panel"', 'class="panel" style="width:80%"'), 'before the right edge'],
  [SECTION.replace('Words', `<div style="height:60px;border:1px solid #333">${'Words '.repeat(9)}</div>Words`), 'box'],
  [SECTION.replace('Words', `<div data-keep-frame style="height:60px;border:1px solid #333">${'Words '.repeat(9)}</div>Words`), null],
  [`${SECTION}<section class="panel" style="padding-left:32px">Another one, further in than the first.</section>`, 'off the 16 px'],
]

/** A long page with views that stay, and what sticks under them. [views' style, bar's style, a word of the finding or null] */
const VIEWS_PAGE = (views, bar) => `<style>*{box-sizing:border-box;margin:0}main{height:500px;overflow-y:auto}button{height:44px}</style><main id="main-content"><div data-phone-line style="height:45px;background:#fff;${views}"><div data-phone-views><button>General</button><button>Keys</button></div></div><p style="height:200px">Words</p><div data-testid="bar" style="height:48px;background:#eee;${bar}">Jump to</div><p style="height:2000px">Words</p></main>`
const VIEWS_CASES = [
  ['position:sticky;top:0;z-index:10', '', null],
  ['position:sticky;top:0;z-index:10', 'position:sticky;top:45px;z-index:20', null],
  ['position:sticky;top:0;z-index:10', 'position:sticky;top:0;z-index:20', 'div[bar] "Jump to" covers the views'],
  ['position:sticky;top:0;z-index:10', 'position:sticky;top:20px;z-index:20', 'covers the views'],
  ['', '', 'leave the screen'],
]

/** Runs the cases in `page`; returns what went wrong, or null. */
export async function phoneFrameSelfTest(page) {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [i, [body, want]] of FRAME_CASES.entries()) {
    await page.setContent(FRAME_PAGE(body))
    const got = phoneFrameProblems(await page.evaluate(phoneFrame))
    if (want ? !got.some((g) => g.includes(want)) : got.length) return `case ${i}: ${got.join(' | ') || 'nothing found'}, expected ${want ?? 'nothing'}`
  }
  for (const [i, [views, bar, want]] of VIEWS_CASES.entries()) {
    await page.setContent(VIEWS_PAGE(views, bar))
    const got = await page.evaluate(phoneViewsHidden)
    if (want ? !got?.includes(want) : got) return `views case ${i}: ${got ?? 'nothing found'}, expected ${want ?? 'nothing'}`
  }
  return null
}
