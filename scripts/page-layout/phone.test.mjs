/**
 * C13 of check-page-layout: a finding names the block, and the frame is read
 * only after the page's widths have stayed the same.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { phoneFrame, phoneFrameProblems, readSettledPhoneFrame } from './phone.mjs'

const FRAME = (body) => `<style>*{box-sizing:border-box;margin:0}body{font:14px/20px sans-serif}main{height:600px}section{padding:12px 16px;border-top:1px solid #ccc}</style><div data-phone-bar style="height:49px"></div><main id="main-content">${body}</main>`

const SPLIT = `<!doctype html>
<style>
  * { box-sizing: border-box; margin: 0 }
  body { font: 14px/20px sans-serif }
  main { min-height: 600px }
  .split { display: grid; grid-template-columns: minmax(30rem, min(clamp(41rem, 42%, 52rem), 100% - 28rem)) 1px minmax(0, 1fr); }
  .split.narrow { grid-template-columns: minmax(0, 1fr); }
  .pad { padding: 12px 16px }
</style>
<div data-phone-bar style="height:49px"></div>
<main id="main-content">
  <div class="split" id="split">
    <div class="list">
      <section class="panel pad" data-testid="audit-status">
        <p>3 errors and 4 warnings are open. Words that start sixteen pixels in.</p>
      </section>
    </div>
    <div></div>
    <div class="detail pad"><p>The selected check pane with more words here.</p></div>
  </div>
</main>
<script>
  const split = document.getElementById('split')
  const apply = () => { split.classList.toggle('narrow', document.documentElement.clientWidth < 976) }
  apply()
  // The check's clock is paused, so this turn has not run when the first read happens.
  window.addEventListener('resize', () => setTimeout(apply, 0))
</script>`

async function withPage(run) {
  const browser = await chromium.launch()
  try {
    await run(browser)
  } finally {
    await browser.close()
  }
}

test('C13 names the block that leaves the wrong room on the right', async () => {
  await withPage(async (browser) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.setContent(FRAME('<section class="panel" style="padding-right:40px" data-testid="audit-status"><p style="margin:0">Words that start sixteen pixels in and run on for a line or two on a phone.</p></section>'))
    const problems = phoneFrameProblems(await page.evaluate(phoneFrame))
    const right = problems.find((p) => p.includes('left on the right'))
    assert.ok(right, `expected a right-edge finding, got: ${problems.join(' | ') || 'nothing'}`)
    assert.match(right, /\bp "/)
    assert.match(right, /Words that start sixteen/)
  })
})

test('C13 names the block when words start off the 16 px', async () => {
  await withPage(async (browser) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.setContent(FRAME('<div style="padding:0 8px"><section class="panel" data-testid="audit-status">Words that start sixteen pixels in and run on for a line or two on a phone.</section></div>'))
    const problems = phoneFrameProblems(await page.evaluate(phoneFrame))
    const left = problems.find((p) => p.includes('words start'))
    assert.ok(left, `expected a left-edge finding, got: ${problems.join(' | ') || 'nothing'}`)
    assert.match(left, /words start 24 px/)
    assert.match(left, /Words that start sixteen/)
  })
})

test('C13 waits until widths stay the same after a resize, then the split is in frame', async () => {
  await withPage(async (browser) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await ctx.clock.install({ time: new Date('2026-12-07T06:00:00Z') })
    const page = await ctx.newPage()
    await page.clock.pauseAt(new Date('2026-12-07T06:00:01Z'))
    await page.setContent(SPLIT)
    await page.setViewportSize({ width: 390, height: 900 })
    const early = phoneFrameProblems(await page.evaluate(phoneFrame))
    assert.ok(early.some((p) => p.includes('left on the right')), `expected the unsettled split to overflow, got: ${early.join(' | ') || 'nothing'}`)
    const settled = phoneFrameProblems(await readSettledPhoneFrame(page, () => page.clock.runFor(50)))
    assert.deepEqual(settled, [])
    await ctx.close()
  })
})
