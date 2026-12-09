/**
 * FILE: pq-tls-probe.test.ts
 * PURPOSE: The raw TLS probe of post-quantum readiness (ADR 0136, _shared/pq-check/tls-probe.ts):
 *          the ClientHellos it sends, how it reads a HelloRetryRequest, a ServerHello, an alert and
 *          a dropped connection, and the P-256 CA check on a certificate chain built here as DER
 *          (a P-256 intermediate like GTS WE1, and an RSA chain like the apps' CloudFront hosts).
 */
import { describe, expect, it } from 'vitest'
import {
  GROUP_X25519MLKEM768,
  HRR_RANDOM,
  buildChainClientHello,
  buildKexClientHello,
  certKeyInfo,
  classifyChain,
  classifyKex,
  parseRecords,
  pickAddress,
  probeHost,
  type ProbeConn,
} from '../../supabase/functions/_shared/pq-check/tls-probe.ts'

// ── DER and TLS builders (test only) ─────────────────────────────────────────

const b = (...xs: number[]) => Uint8Array.from(xs)
function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
function derLen(n: number): Uint8Array {
  if (n < 0x80) return b(n)
  if (n < 0x100) return b(0x81, n)
  return b(0x82, n >> 8, n & 0xff)
}
const der = (tag: number, ...content: Uint8Array[]) => {
  const body = cat(...content)
  return cat(b(tag), derLen(body.length), body)
}
const seq = (...c: Uint8Array[]) => der(0x30, ...c)
const oid = (...bytes: number[]) => der(0x06, b(...bytes))
const OID_EC = oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01)
const OID_P256 = oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07)
const OID_P384 = oid(0x2b, 0x81, 0x04, 0x00, 0x22)
const OID_RSA = oid(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01)
const NULL = b(0x05, 0x00)
const name = (cn: string) => seq(der(0x31, seq(oid(0x55, 0x04, 0x03), der(0x0c, new TextEncoder().encode(cn)))))

function cert(cn: string, key: 'p256' | 'p384' | 'rsa', issuer = 'Root'): Uint8Array {
  const alg = key === 'rsa' ? seq(OID_RSA, NULL) : seq(OID_EC, key === 'p256' ? OID_P256 : OID_P384)
  const spki = seq(alg, der(0x03, b(0x00, 0x04, 1, 2, 3, 4)))
  const tbs = seq(
    der(0xa0, der(0x02, b(2))),
    der(0x02, b(0x01, 0x23)),
    seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02)),
    name(issuer),
    seq(der(0x17, new TextEncoder().encode('260101000000Z')), der(0x17, new TextEncoder().encode('270101000000Z'))),
    name(cn),
    spki,
  )
  return seq(tbs, seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02)), der(0x03, b(0x00, 9, 9)))
}

const u16 = (n: number) => b(n >> 8, n & 0xff)
const u24 = (n: number) => b(n >> 16, (n >> 8) & 0xff, n & 0xff)
const rec = (type: number, payload: Uint8Array) => cat(b(type, 0x03, 0x03), u16(payload.length), payload)
const hs = (type: number, body: Uint8Array) => cat(b(type), u24(body.length), body)
const ext = (type: number, body: Uint8Array) => cat(u16(type), u16(body.length), body)

function serverHello(opts: { retry: boolean; group: number; tls13?: boolean }): Uint8Array {
  const random = opts.retry ? HRR_RANDOM : new Uint8Array(32).fill(7)
  const share = opts.retry ? u16(opts.group) : cat(u16(opts.group), u16(4), b(1, 2, 3, 4))
  const exts = cat(opts.tls13 === false ? new Uint8Array(0) : ext(0x002b, u16(0x0304)), ext(0x0033, share))
  return rec(22, hs(2, cat(u16(0x0303), random, b(0), u16(0x1301), b(0), u16(exts.length), exts)))
}
const alert = (desc: number) => rec(21, b(2, desc))
function certificateMsg(chain: Uint8Array[]): Uint8Array {
  const list = cat(...chain.map((c) => cat(u24(c.length), c)))
  return hs(11, cat(u24(list.length), list))
}
const tls12Hello = hs(2, cat(u16(0x0303), new Uint8Array(32).fill(3), b(0), u16(0xc02b), b(0), u16(0)))

// ── ClientHellos ─────────────────────────────────────────────────────────────

describe('the ClientHellos', () => {
  const fixed = (n: number) => new Uint8Array(n).fill(0xaa)

  it('(a) offers TLS 1.3 only, X25519MLKEM768 only, and an empty key_share', () => {
    const hello = buildKexClientHello('app.example.com', fixed)
    expect([...hello.subarray(0, 3)]).toEqual([22, 0x03, 0x01])
    const hex = Buffer.from(hello).toString('hex')
    // supported_groups: ext 000a, len 4, list len 2, 11ec
    expect(hex).toContain('000a0004000211ec')
    // supported_versions: ext 002b, len 3, list len 2, 0304
    expect(hex).toContain('002b0003020304')
    // key_share: ext 0033, len 2, client_shares len 0
    expect(hex).toContain('003300020000')
    expect(hex).toContain(Buffer.from('app.example.com').toString('hex'))
    // the record length matches what follows the header
    expect(((hello[3] << 8) | hello[4]) + 5).toBe(hello.length)
  })

  it('(b) is a TLS 1.2 hello: no supported_versions, Chrome-like signature algorithms', () => {
    const hex = Buffer.from(buildChainClientHello('app.example.com', fixed)).toString('hex')
    expect(hex).not.toContain('002b0003')
    expect(hex).toContain('000d00120010040308040401050308050501080606 01'.replace(/ /g, ''))
  })
})

// ── key exchange answers ─────────────────────────────────────────────────────

describe('reading the answer to (a)', () => {
  it('a HelloRetryRequest naming 0x11EC: offered', () => {
    expect(classifyKex(serverHello({ retry: true, group: GROUP_X25519MLKEM768 }))).toEqual({ kind: 'offered', via: 'hello_retry' })
  })

  it('a ServerHello with an X25519MLKEM768 share: offered', () => {
    expect(classifyKex(serverHello({ retry: false, group: GROUP_X25519MLKEM768 }))).toEqual({ kind: 'offered', via: 'server_hello' })
  })

  it('a handshake_failure alert: not offered', () => {
    expect(classifyKex(alert(40))).toEqual({ kind: 'not_offered', why: 'the server refused with handshake_failure' })
  })

  it('a protocol_version alert (no TLS 1.3): not offered', () => {
    expect(classifyKex(alert(70)).kind).toBe('not_offered')
  })

  it('nothing at all: the server dropped the connection', () => {
    expect(classifyKex(new Uint8Array(0))).toEqual({ kind: 'dropped' })
  })

  it('bytes that are not TLS: an error, never a pass', () => {
    expect(classifyKex(new TextEncoder().encode('HTTP/1.1 400 Bad Request\r\n')).kind).toBe('error')
  })
})

// ── certificate chains ───────────────────────────────────────────────────────

describe('the P-256 CA check', () => {
  it('reads the key kind and the subject name from DER', () => {
    expect(certKeyInfo(cert('WE1', 'p256'))).toEqual({ key: 'ec-p256', subject: 'WE1' })
    expect(certKeyInfo(cert('Root R4', 'p384'))).toEqual({ key: 'ec-other', subject: 'Root R4' })
    expect(certKeyInfo(cert('Amazon RSA 2048 M02', 'rsa'))).toEqual({ key: 'rsa', subject: 'Amazon RSA 2048 M02' })
    expect(certKeyInfo(b(0x30, 0x05, 1, 2))).toBeNull()
  })

  it('a P-256 leaf → P-256 intermediate (Supabase today) names the intermediate, not the leaf', () => {
    const answer = cat(rec(22, tls12Hello), rec(22, certificateMsg([cert('abc.supabase.co', 'p256'), cert('WE1', 'p256'), cert('Root R4', 'p384')])))
    expect(classifyChain(answer)).toEqual({ kind: 'read', certs: 3, p256Cas: ['WE1'] })
  })

  it('an RSA chain (the apps’ own CloudFront hosts) has no P-256 CA', () => {
    const answer = cat(rec(22, tls12Hello), rec(22, certificateMsg([cert('app.example.com', 'rsa'), cert('Amazon RSA 2048 M02', 'rsa')])))
    expect(classifyChain(answer)).toEqual({ kind: 'read', certs: 2, p256Cas: [] })
  })

  it('reassembles a Certificate message split across two records', () => {
    const msg = cat(tls12Hello, certificateMsg([cert('leaf', 'rsa'), cert('WE1', 'p256')]))
    const cut = 60
    const answer = cat(rec(22, msg.subarray(0, cut)), rec(22, msg.subarray(cut)))
    expect(parseRecords(answer).handshake.length).toBe(msg.length)
    expect(classifyChain(answer)).toMatchObject({ kind: 'read', p256Cas: ['WE1'] })
  })

  it('a server that speaks only TLS 1.3 encrypts its certificates: not checked', () => {
    expect(classifyChain(alert(70))).toEqual({ kind: 'tls13_only' })
    expect(classifyChain(new Uint8Array(0))).toEqual({ kind: 'dropped' })
  })
})

// ── the probe with an injected connection ────────────────────────────────────

function fakeConnect(answers: Record<string, Uint8Array[]>, log: Array<{ address: string; hello: Uint8Array }>) {
  return async (address: string): Promise<ProbeConn> => {
    let chunks: Uint8Array[] = []
    return {
      async write(p) {
        log.push({ address, hello: p })
        // (a) carries supported_versions 0x0304; (b) does not.
        chunks = [...(Buffer.from(p).toString('hex').includes('002b0003020304') ? answers.kex : answers.chain)]
        return p.length
      },
      async read(buf) {
        const next = chunks.shift()
        if (!next) return null
        buf.set(next)
        return next.length
      },
      close() {},
    }
  }
}

describe('probeHost', () => {
  it('opens at most 2 connections, to the address resolved once, and reads both answers', async () => {
    const log: Array<{ address: string; hello: Uint8Array }> = []
    const connect = fakeConnect({
      kex: [serverHello({ retry: true, group: GROUP_X25519MLKEM768 })],
      chain: [cat(rec(22, tls12Hello), rec(22, certificateMsg([cert('leaf', 'p256'), cert('WE1', 'p256')])))],
    }, log)
    const out = await probeHost('abc.supabase.co', { connect, resolve: async () => ['104.18.38.10'] })
    expect(out.kex).toEqual({ kind: 'offered', via: 'hello_retry' })
    expect(out.chain).toEqual({ kind: 'read', certs: 2, p256Cas: ['WE1'] })
    expect(log).toHaveLength(2)
    expect(log.every((l) => l.address === '104.18.38.10')).toBe(true)
  })

  it('never connects to a host that resolves to a private address', async () => {
    const log: Array<{ address: string; hello: Uint8Array }> = []
    const out = await probeHost('evil.example.com', { connect: fakeConnect({ kex: [], chain: [] }, log), resolve: async () => ['10.0.0.5'] })
    expect(log).toHaveLength(0)
    expect(out.kex.kind).toBe('skipped')
    expect(await pickAddress('localhost', null)).toBeNull()
    expect(await pickAddress('127.0.0.1', null)).toBeNull()
  })

  it('a connection that never answers times out as an error, not a pass', async () => {
    const hang = async (): Promise<ProbeConn> => ({ write: async (p) => p.length, read: () => new Promise(() => {}), close() {} })
    const out = await probeHost('app.example.com', { connect: hang, resolve: async () => ['93.184.216.34'], timeoutMs: 20 })
    expect(out.kex).toEqual({ kind: 'error', why: 'timed out after 5 s' })
    expect(out.chain.kind).toBe('error')
  })
})
