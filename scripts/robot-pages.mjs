#!/usr/bin/env node
/**
 * FILE: scripts/robot-pages.mjs
 * PURPOSE: Once a day, open the pages of our robot tests that only a browser can read, and bring
 *          the text they show and the addresses of their links to qa-story-runner, which scores it (ADR 0175). The `robot-pages`
 *          job of e2e-realworld.yml runs this.
 *
 * The job can ask GitHub for an identity token, so it installs nothing: Node's own modules and the
 * Chrome of the runner image. Chrome gets a clean environment (no token in it), its own profile
 * and its sandbox, and is steered through a pipe, which no page can reach.
 *
 * The log is public. It gets numbers only: no address, no test, no text of a page, no error of Chrome.
 *
 * A page that cannot be read sends nothing, and its test stays "skipped". The job is red only when
 * it could not do its work at all: no token, no list, no Chrome, or a text that was not taken.
 *
 * USAGE: ENTRY_URL=… OIDC_AUDIENCE=… node scripts/robot-pages.mjs
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The longest a page may take to settle. Then it is read as it stands: a clock on it never stops. */
const SETTLE_MS = 30_000
/** Before this a page is not finished, even if it stands still: it may show its frame and wait for its data. */
const AT_LEAST_MS = 10_000
/** After that, the same text this many seconds in a row is a page that has finished. */
const STILL_FOR = 3
/** A page's text may have this many bytes; the server refuses 512 KB and more. */
const MAX_TEXT_BYTES = 400 * 1024

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** `promise`, or a refusal after `ms`: a page that shows a dialog answers nothing. */
function within(ms, promise) {
  let timer
  return Promise.race([promise, new Promise((_, no) => (timer = setTimeout(() => no(new Error('no answer in time')), ms)))]).finally(() => clearTimeout(timer))
}

/** Start Chrome and return `send(method, params, sessionId)` and `close()`. */
export async function startChrome({ binary = 'google-chrome', userAgent, flags = [], settleMs } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'robot-pages-'))
  const chrome = spawn(
    binary,
    ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', '--mute-audio', '--window-size=1280,900', ...(userAgent ? [`--user-agent=${userAgent}`] : []), ...flags],
    { env: { PATH: process.env.PATH, HOME: profile, LANG: 'en_US.UTF-8' }, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  )
  const waiting = new Map()
  const refuseAll = () => {
    for (const { no } of waiting.values()) no(new Error('Chrome has ended'))
    waiting.clear()
  }
  chrome.on('error', refuseAll)
  chrome.on('exit', refuseAll)
  chrome.stdio[3].on('error', refuseAll)
  let rest = Buffer.alloc(0)
  chrome.stdio[4].on('data', (chunk) => {
    rest = Buffer.concat([rest, chunk])
    for (let end; (end = rest.indexOf(0)) >= 0; rest = rest.subarray(end + 1)) {
      const message = JSON.parse(rest.subarray(0, end).toString('utf8'))
      const call = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) call?.no(new Error(message.error.message))
      else call?.yes(message.result)
    }
  })
  let id = 0
  const send = (method, params = {}, sessionId) =>
    within(15_000, new Promise((yes, no) => {
      waiting.set(++id, { yes, no })
      chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`)
    }))
  const close = async () => {
    const ended = new Promise((done) => (chrome.exitCode !== null || chrome.pid === undefined ? done() : chrome.once('exit', done)))
    chrome.kill()
    await within(5_000, ended).catch(() => chrome.kill('SIGKILL'))
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  try {
    await send('Browser.getVersion')
  } catch (err) {
    await close()
    throw err
  }
  return { read: (url) => readPage(send, url, settleMs), close }
}

const host = (name) => name.replace(/^www\./, '')

/** The text `url` shows once it stands still, then the addresses of its links, or null: an error page, another site, no text, too much text. */
async function readPage(send, url, settleMs = SETTLE_MS) {
  // A context of its own: no cookie of one app's page is there for the next.
  const { browserContextId } = await send('Target.createBrowserContext')
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    if ((await send('Page.navigate', { url }, sessionId)).errorText) return null
    const expression = `JSON.stringify({
      text: document.body?.innerText ?? '', links: [...new Set([...document.links].map((a) => a.href))], host: location.hostname, done: document.readyState === 'complete',
      status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0 })`
    let page = null
    let still = 0
    for (const start = Date.now(); Date.now() < start + settleMs && (still < STILL_FOR || Date.now() < start + AT_LEAST_MS); ) {
      await sleep(1_000)
      // Between two pages (a redirect in the browser) there is nothing to ask; the next second there is.
      const answer = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId).catch(() => null)
      const now = answer?.result?.value ? JSON.parse(answer.result.value) : null
      still = now?.done && now.text.trim() && now.text === page?.text ? still + 1 : 0
      page = now
    }
    if (!page || page.status < 200 || page.status > 299 || host(page.host) !== host(new URL(url).hostname)) return null
    if (!page.text.trim()) return null
    // A test may ask where a page leads ("/learn"), as the page reader's text says it too.
    const all = [page.text, ...page.links].join('\n')
    return Buffer.byteLength(all) <= MAX_TEXT_BYTES ? all : null
  } finally {
    await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {})
  }
}

/** A new token for every call: they live for minutes, and so does the reading. */
async function askServer(body) {
  const { ENTRY_URL, OIDC_AUDIENCE, ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN } = process.env
  const minted = await fetch(`${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(OIDC_AUDIENCE)}`, {
    headers: { Authorization: `Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!minted.ok) throw new Error(`GitHub gave no identity token (HTTP ${minted.status}).`)
  const res = await fetch(ENTRY_URL, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${(await minted.json()).value}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`The server refused ${body ? 'a text' : 'the list of pages'} (HTTP ${res.status}).`)
  return (await res.json()).data
}

/** Read every page that waits and bring its text. Returns the numbers for the log. */
export async function readAndBring({ ask, start }) {
  const { pages, user_agent: userAgent } = await ask()
  const count = { waiting: pages.length, read: 0, stored: 0, refused: 0 }
  if (pages.length === 0) return count
  const chrome = await start({ userAgent })
  try {
    for (const { story_id, url } of pages) {
      const text = await chrome.read(url).catch(() => null)
      if (text === null) continue
      count.read++
      await ask({ story_id, text }).then((data) => data.stored && count.stored++, () => count.refused++)
    }
  } finally {
    await chrome.close()
  }
  return count
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { waiting, read, stored, refused } = await readAndBring({ ask: askServer, start: startChrome })
    console.log(`Pages that wait for a browser: ${waiting}. Read: ${read}. Results stored: ${stored}.`)
    if (read < waiting) console.log(`::warning::${waiting - read} page(s) could not be read; their tests stay skipped.`)
    if (refused > 0) {
      console.log(`::error::${refused} text(s) were not taken by the server.`)
      process.exitCode = 1
    }
  } catch (err) {
    // Only our own sentences reach the public log; anything else could name a page.
    const ours = err instanceof Error && /^(GitHub gave no|The server refused)/.test(err.message)
    console.log(`::error::${ours ? err.message : 'The pages could not be opened: no answer from GitHub, the server or Chrome.'}`)
    process.exitCode = 1
  }
}
