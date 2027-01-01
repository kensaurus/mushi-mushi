/**
 * FILE: scripts/sync-host-identity-secret.test.mjs
 * PURPOSE: The script says where the secret of the app you asked for lives, and refuses an app it
 *          does not know before it asks the server anything: --rotate replaces the live secret at once.
 *
 * USAGE: node --test scripts/sync-host-identity-secret.test.mjs   (in the root `test:scripts`)
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./sync-host-identity-secret.mjs', import.meta.url))
const YEN_YEN = '6e7e0c3a-a777-4f1e-a699-6515993cf3bd'
const GLOT = '542b34e0-019e-41fe-b900-7b637717bb86'

describe('sync-host-identity-secret', () => {
  const asked = []
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`)
    const data = { configured: true, createdAt: '2027-01-01T00:00:00Z', ...(req.method === 'POST' ? { secret: "s3cr'et" } : {}) }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, data }))
  })
  before(() => new Promise((up) => server.listen(0, '127.0.0.1', up)))
  after(() => server.close())
  beforeEach(() => (asked.length = 0))

  const run = (...args) =>
    new Promise((done) => {
      const env = { ...process.env, MUSHI_ADMIN_JWT: 'test', MUSHI_API_ENDPOINT: `http://127.0.0.1:${server.address().port}` }
      execFile(process.execPath, [SCRIPT, ...args], { env }, (err, out, errors) => done({ code: err?.code ?? 0, out, errors }))
    })

  it("gives glot.it its function's two edge secrets", async () => {
    const { code, out } = await run('--project', GLOT, '--rotate')
    assert.equal(code, 0)
    assert.deepEqual(asked, [`POST /v1/admin/projects/${GLOT}/identity-secret`])
    assert.match(out, /^MUSHI_IDENTITY_SECRET="s3cr'et"$/m)
    assert.match(out, new RegExp(`^MUSHI_PROJECT_ID="${GLOT}"$`, 'm'))
    assert.match(out, /glot-mushi-identity-token/)
    assert.doesNotMatch(out, /mushi_identity_config|yen-yen/)
  })

  it('gives yen-yen the row its functions read, not edge secrets that the row overrules', async () => {
    const { code, out } = await run('--project', YEN_YEN, '--rotate')
    assert.equal(code, 0)
    assert.match(out, /update private\.mushi_identity_config/)
    assert.match(out, /identity_secret = 's3cr''et'/)
    assert.match(out, new RegExp(`mushi_project_id = '${YEN_YEN}'`))
    assert.match(out, /mushi-identity-token and account-deletion/)
    assert.doesNotMatch(out, /MUSHI_IDENTITY_SECRET=|glot/)
  })

  it('shows the state of a known app without changing it', async () => {
    const { code, out } = await run('--project', YEN_YEN)
    assert.equal(code, 0)
    assert.deepEqual(asked, [`GET /v1/admin/projects/${YEN_YEN}/identity-secret`])
    assert.match(out, /"configured": true/)
    assert.match(out, /private\.mushi_identity_config/)
  })

  for (const [what, project] of [
    ['an unknown app', '00000000-0000-4000-8000-000000000000'],
    ['the-wanting-mind, which signs nothing', '2ac49170-e89a-4d82-a982-bcbda1d3244d'],
    ['help-her-take-photo, which signs nothing', 'e4523271-f609-465f-8b27-00199b39f050'],
    ['a name every object has', 'constructor'],
  ]) {
    it(`refuses ${what} and asks the server nothing`, async () => {
      for (const more of [[], ['--rotate']]) {
        const { code, out, errors } = await run('--project', project, ...more)
        assert.equal(code, 1)
        assert.equal(out, '')
        assert.match(errors, /Nothing was changed/)
        assert.match(errors, /yen-yen/)
        assert.match(errors, /glot\.it/)
      }
      assert.deepEqual(asked, [])
    })
  }
})
