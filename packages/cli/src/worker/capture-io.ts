/**
 * FILE: packages/cli/src/worker/capture-io.ts
 * PURPOSE: Two small readers a Screens capture needs (ADR 0079), with no
 *          dependency:
 *
 *            - the APK out of the GitHub artifact's zip (stored or deflated
 *              entries, the central directory read for the sizes);
 *            - a WebSocket to the app's WebView devtools socket (Chrome
 *              DevTools Protocol on 127.0.0.1 through `adb forward`), so the
 *              worker can open each route inside the app. Node 20 has no
 *              WebSocket of its own.
 *
 *          The frame and zip parsers are pure and unit-tested.
 */

import { randomBytes } from 'node:crypto'
import { connect, type Socket } from 'node:net'
import { inflateRawSync } from 'node:zlib'

// ── The artifact's zip ──────────────────────────────────────────────────────

/** Pure: the one `.apk` in a zip (a debug one first), or why there is none. */
export function apkFromZip(zip: Buffer): { ok: true; name: string; apk: Buffer } | { ok: false; message: string } {
  const EOCD = 0x06054b50
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return { ok: false, message: 'the build download is not a zip file' }
  const count = zip.readUInt16LE(eocd + 10)
  let at = zip.readUInt32LE(eocd + 16)
  const entries: Array<{ name: string; method: number; size: number; csize: number; local: number }> = []
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) return { ok: false, message: 'the build zip is damaged' }
    const method = zip.readUInt16LE(at + 10)
    const csize = zip.readUInt32LE(at + 20)
    const size = zip.readUInt32LE(at + 24)
    const nameLen = zip.readUInt16LE(at + 28)
    const extraLen = zip.readUInt16LE(at + 30)
    const commentLen = zip.readUInt16LE(at + 32)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.subarray(at + 46, at + 46 + nameLen).toString('utf8')
    entries.push({ name, method, size, csize, local })
    at += 46 + nameLen + extraLen + commentLen
  }
  const apks = entries.filter((e) => /\.apk$/i.test(e.name) && !e.name.endsWith('/'))
  const pick = apks.find((e) => /debug/i.test(e.name)) ?? apks[0]
  if (!pick) return { ok: false, message: 'the build has no .apk file in it' }
  if (pick.csize === 0xffffffff || pick.size === 0xffffffff) return { ok: false, message: 'the APK is too large to read' }
  if (pick.local + 30 > zip.length || zip.readUInt32LE(pick.local) !== 0x04034b50) return { ok: false, message: 'the build zip is damaged' }
  const start = pick.local + 30 + zip.readUInt16LE(pick.local + 26) + zip.readUInt16LE(pick.local + 28)
  const data = zip.subarray(start, start + pick.csize)
  if (data.length !== pick.csize) return { ok: false, message: 'the build zip is cut short' }
  let apk: Buffer
  if (pick.method === 0) apk = Buffer.from(data)
  else if (pick.method === 8) {
    try {
      apk = inflateRawSync(data)
    } catch {
      return { ok: false, message: 'the APK in the build zip could not be unpacked' }
    }
  } else return { ok: false, message: `the build zip uses a compression this worker does not read (${pick.method})` }
  if (apk.length !== pick.size) return { ok: false, message: 'the APK in the build zip has the wrong size' }
  return { ok: true, name: pick.name.split('/').pop()!, apk }
}

// ── WebSocket frames (RFC 6455) ─────────────────────────────────────────────

/** @internal Pure: one client frame (always masked, as a client must). */
export function encodeWsFrame(payload: Buffer, opcode = 0x1, mask: Buffer = randomBytes(4)): Buffer {
  const len = payload.length
  const head = len < 126 ? Buffer.alloc(2) : len < 65_536 ? Buffer.alloc(4) : Buffer.alloc(10)
  head[0] = 0x80 | (opcode & 0x0f)
  if (len < 126) head[1] = 0x80 | len
  else if (len < 65_536) {
    head[1] = 0x80 | 126
    head.writeUInt16BE(len, 2)
  } else {
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(len), 2)
  }
  const body = Buffer.alloc(len)
  for (let i = 0; i < len; i++) body[i] = payload[i]! ^ mask[i % 4]!
  return Buffer.concat([head, mask, body])
}

/** @internal Pure: the whole frames in `buf` and what is left over. */
export function decodeWsFrames(buf: Buffer): { frames: Array<{ fin: boolean; opcode: number; payload: Buffer }>; rest: Buffer } {
  const frames: Array<{ fin: boolean; opcode: number; payload: Buffer }> = []
  let at = 0
  for (;;) {
    if (buf.length - at < 2) break
    const b0 = buf[at]!
    const b1 = buf[at + 1]!
    let len = b1 & 0x7f
    let head = 2
    if (len === 126) {
      if (buf.length - at < 4) break
      len = buf.readUInt16BE(at + 2)
      head = 4
    } else if (len === 127) {
      if (buf.length - at < 10) break
      const big = buf.readBigUInt64BE(at + 2)
      if (big > BigInt(64 * 1024 * 1024)) throw new Error('a devtools message over 64 MB')
      len = Number(big)
      head = 10
    }
    const masked = (b1 & 0x80) !== 0
    const maskAt = at + head
    const dataAt = maskAt + (masked ? 4 : 0)
    if (buf.length < dataAt + len) break
    let payload = buf.subarray(dataAt, dataAt + len)
    if (masked) {
      const m = buf.subarray(maskAt, maskAt + 4)
      payload = Buffer.from(payload.map((x, i) => x ^ m[i % 4]!))
    }
    frames.push({ fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, payload: Buffer.from(payload) })
    at = dataAt + len
  }
  return { frames, rest: buf.subarray(at) }
}

// ── A devtools session ──────────────────────────────────────────────────────

export interface CdpSession {
  /** Send one method and wait for its answer (or its error). */
  send<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>
  close(): void
}

/** Open a devtools WebSocket on this machine (ws://127.0.0.1:<port>/…) and speak CDP over it. */
export function openCdp(wsUrl: string, timeoutMs = 10_000): Promise<CdpSession> {
  const url = new URL(wsUrl)
  if (url.protocol !== 'ws:' || (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')) return Promise.reject(new Error('the devtools address is not on this machine'))
  return new Promise((resolve, reject) => {
    const sock: Socket = connect({ host: '127.0.0.1', port: Number(url.port) })
    const key = randomBytes(16).toString('base64')
    let upgraded = false
    let buf = Buffer.alloc(0)
    let parts: Buffer[] = []
    let nextId = 1
    const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>()
    const fail = (e: Error) => {
      for (const w of waiting.values()) {
        clearTimeout(w.timer)
        w.fail(e)
      }
      waiting.clear()
    }
    const timer = setTimeout(() => {
      sock.destroy()
      reject(new Error('the app WebView did not answer devtools'))
    }, timeoutMs)
    sock.on('error', (e) => {
      clearTimeout(timer)
      fail(e)
      if (!upgraded) reject(e)
    })
    sock.on('close', () => fail(new Error('the devtools connection closed')))
    sock.on('connect', () => {
      sock.write(`GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: 127.0.0.1:${url.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
    })
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n')
        if (end < 0) return
        const head = buf.subarray(0, end).toString('latin1')
        if (!/^HTTP\/1\.1 101/.test(head)) {
          clearTimeout(timer)
          sock.destroy()
          reject(new Error('devtools refused the connection'))
          return
        }
        upgraded = true
        clearTimeout(timer)
        buf = buf.subarray(end + 4)
        resolve({
          send<T>(method: string, params: Record<string, unknown> = {}, ms = 30_000): Promise<T> {
            const id = nextId++
            return new Promise<T>((ok, no) => {
              const t = setTimeout(() => {
                waiting.delete(id)
                no(new Error(`devtools ${method} timed out`))
              }, ms)
              waiting.set(id, { ok: ok as (v: unknown) => void, fail: no, timer: t })
              sock.write(encodeWsFrame(Buffer.from(JSON.stringify({ id, method, params }))))
            })
          },
          close() {
            try {
              sock.write(encodeWsFrame(Buffer.alloc(0), 0x8))
            } catch {
              /* already closed */
            }
            sock.destroy()
          },
        })
      }
      let decoded
      try {
        decoded = decodeWsFrames(buf)
      } catch (e) {
        sock.destroy()
        fail(e as Error)
        return
      }
      buf = Buffer.from(decoded.rest)
      for (const f of decoded.frames) {
        if (f.opcode === 0x9) sock.write(encodeWsFrame(f.payload, 0xa))
        if (f.opcode === 0x8) sock.destroy()
        if (f.opcode !== 0x1 && f.opcode !== 0x0) continue
        parts.push(f.payload)
        if (!f.fin) continue
        const text = Buffer.concat(parts).toString('utf8')
        parts = []
        let msg: { id?: number; result?: unknown; error?: { message?: string } }
        try {
          msg = JSON.parse(text)
        } catch {
          continue
        }
        const w = typeof msg.id === 'number' ? waiting.get(msg.id) : undefined
        if (!w) continue
        waiting.delete(msg.id!)
        clearTimeout(w.timer)
        if (msg.error) w.fail(new Error(String(msg.error.message ?? 'devtools error').slice(0, 200)))
        else w.ok(msg.result)
      }
    })
  })
}

/**
 * The script that opens one route inside the app: a single-page app's router
 * first (pushState and popstate), then a full load when the page did not
 * change. The route goes in as a JSON string, never as code.
 */
export function navigateExpression(path: string): string {
  return `(async (path) => {
  const read = () => (document.body ? document.body.innerText.slice(0, 4000) : '')
  const target = new URL(path, location.origin)
  const want = target.pathname + target.search
  if (location.pathname + location.search === want) return 'same'
  const before = read()
  history.pushState({}, '', want)
  dispatchEvent(new PopStateEvent('popstate', { state: {} }))
  await new Promise((r) => setTimeout(r, 1500))
  if (read() !== before) return 'spa'
  location.assign(want)
  return 'load'
})(${JSON.stringify(path)})`
}
