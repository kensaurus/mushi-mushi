/** A JSON body that is not accepted as plain JSON on its way to the API (ADR 0155). */
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { refusedByHost, sendJson } from './encoded-body.js'

const hostPage = () => new Response('<html></html>', { status: 403, headers: { 'content-type': 'text/html' } })
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const url = 'https://api.example.com/functions/v1/api/v1/admin/x'
const init = { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mushi-Api-Key': 'k' }, body: JSON.stringify({ note: 'The page stays white. 😀' }) }

it('is sent once more, encoded, with the same key, to a server that reads that form', async () => {
  const doFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(json({ encoded_body: true })).mockResolvedValueOnce(json({ ok: true }))
  expect((await sendJson(url, init, doFetch)).status).toBe(200)
  const second = doFetch.mock.calls[2]![1]!
  expect(second.headers).toMatchObject({ 'Content-Type': 'application/json; encoded=base64', 'X-Mushi-Api-Key': 'k' })
  expect(Buffer.from((JSON.parse(String(second.body)) as { mushiBase64: string }).mushiBase64, 'base64').toString('utf8')).toBe(init.body)
})

it('stays refused, and is not sent again, when the server does not say that it reads that form', async () => {
  const doFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(hostPage()).mockResolvedValueOnce(json({ status: 'ok' }))
  expect(refusedByHost(await sendJson('https://old.example.com/api/v1/admin/x', init, doFetch))).toBe(true)
  expect(doFetch).toHaveBeenCalledTimes(2)
})

it('is the same code as @mushi-mushi/core', () => {
  const code = (path: string) =>
    readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/^\/\*\*[\s\S]*?\*\//, '').replace(/^export /gm, '')
  expect(code('./encoded-body.ts')).toBe(code('../../core/src/encoded-body.ts'))
})
