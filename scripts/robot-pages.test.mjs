/**
 * FILE: scripts/robot-pages.test.mjs
 * PURPOSE: The daily browser job (ADR 0175): what it sends, what it leaves alone, and that the job
 *          around it stays small, because it can ask GitHub for an identity token.
 *
 * USAGE: node --test scripts/robot-pages.test.mjs   (in the root `test:scripts`)
 *        ROBOT_PAGES_CHROME=<path to Chrome> also opens real pages on this computer.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { describe, it } from 'node:test'
import { readAndBring, startChrome } from './robot-pages.mjs'

describe('readAndBring', () => {
  const pages = ['a', 'b', 'c'].map((id) => ({ story_id: id, url: `https://example.com/${id}` }))

  it('sends the text it read and nothing for a page it could not read', async () => {
    const sent = []
    let closed = 0
    const ask = async (body) => (body ? (sent.push(body), { stored: true }) : { pages, user_agent: 'UA' })
    const start = async ({ userAgent }) => {
      assert.equal(userAgent, 'UA')
      return {
        read: async (url) => {
          if (url.endsWith('b')) throw new Error('crashed')
          return url.endsWith('c') ? null : 'Hello'
        },
        close: async () => closed++,
      }
    }
    assert.deepEqual(await readAndBring({ ask, start }), { waiting: 3, read: 1, stored: 1, refused: 0 })
    assert.deepEqual(sent, [{ story_id: 'a', text: 'Hello' }])
    assert.equal(closed, 1)
  })

  it('goes on after a text the server refused, and counts it', async () => {
    const ask = async (body) => {
      if (body?.story_id === 'a') throw new Error('HTTP 500')
      return body ? { stored: body.story_id !== 'b' } : { pages }
    }
    const start = async () => ({ read: async () => 'Hello', close: async () => {} })
    assert.deepEqual(await readAndBring({ ask, start }), { waiting: 3, read: 3, stored: 1, refused: 1 })
  })

  it('starts no Chrome when no page waits', async () => {
    const start = () => assert.fail('not needed')
    assert.deepEqual(await readAndBring({ ask: async () => ({ pages: [] }), start }), { waiting: 0, read: 0, stored: 0, refused: 0 })
  })
})

describe('the robot-pages job', () => {
  const workflow = readFileSync(new URL('../.github/workflows/e2e-realworld.yml', import.meta.url), 'utf8')
  const [before, job] = workflow.split('\n  robot-pages:\n')

  it('is the only job with a token, and runs on master only, never for a pull request', () => {
    assert.ok(job, 'job robot-pages not found, or not the last one')
    assert.doesNotMatch(before.replace(/#.*$/gm, ''), /id-token/)
    assert.match(job, /\n {4}permissions:\n {6}contents: read\n {6}id-token: write\n {4}\w/)
    assert.match(job, /\n {4}if: \$\{\{ github\.repository == 'kensaurus\/mushi-mushi' && github\.ref == 'refs\/heads\/master' && github\.event_name != 'pull_request' \}\}/)
  })

  it('installs nothing and keeps nothing', () => {
    assert.doesNotMatch(job.replace(/#.*$/gm, ''), /pnpm|npm |npx|playwright|apt|upload-artifact|cache:|secrets\.(?!SUPABASE_PROJECT_REF)/)
  })
})

describe('with a real Chrome', { skip: !process.env.ROBOT_PAGES_CHROME }, () => {
  const html = {
    '/drawn': '<div id=root></div><script>setTimeout(() => { root.innerText = "Ask for advice" }, 1500)</script>',
    '/shell': '<h1>Advice</h1><div id=root>Loading</div><script>setTimeout(() => { root.innerText = "Ask for advice" }, 6500)</script>',
    '/clock': '<p>Simulator</p><p id=t></p><script>setInterval(() => { t.innerText = Date.now() }, 100)</script>',
    '/dialog': '<p>Hello</p><script>setTimeout(() => alert(1), 200)</script>',
    '/moved': '<script>location.replace("/drawn")</script>',
    '/away': `<script>location.replace(location.href.replace("localhost", "127.0.0.1").replace("away", "drawn"))</script>`,
    '/links': '<p>Hello</p><a href="/learn">Lessons</a> <a href="/learn">All lessons</a>',
    '/blank': '<div id=root></div><a href="/learn"></a>',
    '/long': `<p>${'word '.repeat(100_000)}</p>`,
  }

  it('reads what a page draws, and nothing from an error page, another site, or a blank or endless one', { timeout: 280_000 }, async () => {
    const agents = []
    const server = createServer((req, res) => {
      agents.push(req.headers['user-agent'])
      res.writeHead(html[req.url] ? 200 : 404, { 'Content-Type': 'text/html' }).end(html[req.url] ?? '<p>Ask for advice</p>')
    })
    await new Promise((up) => server.listen(0, up))
    const at = (path) => `http://localhost:${server.address().port}${path}`
    const chrome = await startChrome({ binary: process.env.ROBOT_PAGES_CHROME, userAgent: 'RobotUA/1', flags: (process.env.ROBOT_PAGES_FLAGS ?? '').split(' ').filter(Boolean), settleMs: 15_000 })
    try {
      assert.equal(await chrome.read(at('/drawn')), 'Ask for advice')
      assert.match(await chrome.read(at('/shell')), /Ask for advice/, 'a page that stands still while it loads is not finished')
      assert.match(await chrome.read(at('/clock')), /^Simulator\s+\d+$/)
      assert.equal(await chrome.read(at('/moved')), 'Ask for advice')
      assert.equal(await chrome.read(at('/links')), `Hello\n\nLessons All lessons\n${at('/learn')}`)
      for (const path of ['/missing', '/away', '/blank', '/long']) assert.equal(await chrome.read(at(path)), null, path)
      assert.equal(await chrome.read('http://localhost:1/'), null)
      assert.equal(await chrome.read(at('/dialog')).catch(() => null), null)
      assert.equal(await chrome.read(at('/drawn')), 'Ask for advice', 'still works after a page with a dialog')
      assert.deepEqual([...new Set(agents)], ['RobotUA/1'])
    } finally {
      await chrome.close()
      server.close()
    }
  })

  it('says so when there is no Chrome', async () => {
    await assert.rejects(startChrome({ binary: '/nowhere/chrome' }))
  })
})
