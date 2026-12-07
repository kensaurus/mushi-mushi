#!/usr/bin/env node
/**
 * Turns an HTML storyboard into a small animated GIF (and a PNG of its first frame).
 *
 * A storyboard is one HTML page that sets
 *   window.storyboard = { size: [width, height], frames: [ms, ...], draw(i) }
 * draw(i) puts the page in frame i's state. Frame 0 must tell the whole story on its own: GitHub shows only the
 * first frame to people who turn animation off, and the PNG is that frame.
 *
 * The render stops with an error when text in frame 0 is wider than its box or runs off the canvas (mark a
 * box whose text must not be cut with data-fit, and give it overflow: hidden), or when the GIF is 1 MB or more.
 *
 * Setup, once, in a scratch folder (none of this is a dependency of the repo):
 *   npm i playwright-core gifenc pngjs && cp <this file> .
 * Run (CHROMIUM = a Chromium binary; --profile = a browser profile folder you keep, never a throwaway one):
 *   CHROMIUM=... node render-gif.mjs before-after.html ../before-after.gif --profile <dir> [--still x.png] [--query ?ja]
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import gifenc from 'gifenc'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'

const { GIFEncoder, applyPalette, quantize } = gifenc
const [page, out] = process.argv.slice(2)
const flag = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : '')
const CLEAR = 255
const MAX_BYTES = 1024 * 1024

const context = await chromium.launchPersistentContext(path.resolve(flag('--profile')), { executablePath: process.env.CHROMIUM })
const tab = await context.newPage()
await tab.goto(`${pathToFileURL(path.resolve(page)).href}${flag('--query')}`)
await tab.evaluate(() => document.fonts.ready)
const [W, H] = await tab.evaluate(() => window.storyboard.size)
await tab.setViewportSize({ width: W, height: H })
const delays = await tab.evaluate(() => window.storyboard.frames)

await tab.evaluate(() => window.storyboard.draw(0))
const overflow = await tab.evaluate(() => {
  const bad = []
  for (const el of document.querySelectorAll('[data-fit]')) if (el.scrollWidth > el.clientWidth + 1) bad.push(`"${el.textContent.trim()}" is wider than its box`)
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (el.childElementCount === 0 && el.textContent.trim() && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1)) bad.push(`"${el.textContent.trim()}" runs off the canvas`)
  }
  return bad
})
if (overflow.length) {
  console.error(`${page}${flag('--query')}:\n  ${overflow.join('\n  ')}`)
  process.exit(1)
}
if (flag('--still')) writeFileSync(flag('--still'), await tab.screenshot({ omitBackground: true }))

const shots = []
for (let i = 0; i < delays.length; i++) {
  await tab.evaluate((n) => window.storyboard.draw(n), i)
  shots.push(PNG.sync.read(await tab.screenshot({ omitBackground: true })).data)
}
await context.close()

// One palette for every frame, so a still area never flickers. Slot 255 means "keep the pixel below".
const sample = []
for (const s of shots) for (let p = 0; p < s.length; p += 16) if (s[p + 3] > 127) sample.push(s[p], s[p + 1], s[p + 2], 255)
const palette = quantize(Uint8Array.from(sample), CLEAR)
while (palette.length <= CLEAR) palette.push([255, 255, 255])

const gif = GIFEncoder()
let last = null
shots.forEach((s, i) => {
  const index = applyPalette(s, palette.slice(0, CLEAR))
  const frame = Uint8Array.from(index, (v, p) => (s[p * 4 + 3] <= 127 || (last && last[p] === v) ? CLEAR : v))
  gif.writeFrame(frame, W, H, { palette: i ? undefined : palette, delay: delays[i], transparent: true, transparentIndex: CLEAR, dispose: 1, repeat: 0 })
  last = index
})
gif.finish()
const bytes = gif.bytes()
if (bytes.length >= MAX_BYTES) {
  console.error(`${out}: ${Math.round(bytes.length / 1024)} KB, over the 1 MB limit. Use fewer frames or fewer colours.`)
  process.exit(1)
}
writeFileSync(out, bytes)
console.log(`${out}: ${W}x${H}, ${shots.length} frames, ${delays.reduce((a, b) => a + b, 0) / 1000} s, ${Math.round(bytes.length / 1024)} KB`)
