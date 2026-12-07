#!/usr/bin/env node
/**
 * Turns an HTML storyboard into a small animated GIF for the README.
 *
 *   npm i --prefix <scratch> playwright-core gifenc pngjs     # not a dependency of this repo
 *   node render-gif.mjs before-after.html ../before-after.gif --profile <kept browser profile dir>
 *
 * A storyboard page sets window.storyboard = { frames: [ms, ...], draw(i) }. Frame 0 must tell the whole
 * story on its own: GitHub shows only the first frame to people who turn animation off.
 * Copy this file next to the scratch node_modules to run it. CHROMIUM = path of the browser to use.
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
const [W, H] = [1200, 630]
const CLEAR = 255

const context = await chromium.launchPersistentContext(path.resolve(flag('--profile')), {
  executablePath: process.env.CHROMIUM,
  viewport: { width: W, height: H },
})
const tab = await context.newPage()
await tab.goto(`${pathToFileURL(path.resolve(page)).href}${flag('--query')}`)
await tab.evaluate(() => document.fonts.ready)
const delays = await tab.evaluate(() => window.storyboard.frames)
const shots = []
for (let i = 0; i < delays.length; i++) {
  await tab.evaluate((n) => window.storyboard.draw(n), i)
  shots.push(PNG.sync.read(await tab.screenshot({ omitBackground: true })).data)
}
if (flag('--still')) writeFileSync(flag('--still'), await (async () => (await tab.evaluate(() => window.storyboard.draw(0)), tab.screenshot()))())
await context.close()

// One palette for every frame, so a still area never flickers. Slot 255 means "keep the pixel below".
const sample = new Uint8Array(shots.length * W * H)
let n = 0
for (const s of shots) for (let p = 0; p < s.length && n + 4 <= sample.length; p += 16) if (s[p + 3] > 127) for (let c = 0; c < 4; c++) sample[n++] = c === 3 ? 255 : s[p + c]
const palette = quantize(new Uint8Array(sample.buffer.slice(0, n - (n % 4))), CLEAR)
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
writeFileSync(out, gif.bytes())
console.log(`${out}: ${shots.length} frames, ${delays.reduce((a, b) => a + b, 0) / 1000} s, ${Math.round(gif.bytes().length / 1024)} KB`)
