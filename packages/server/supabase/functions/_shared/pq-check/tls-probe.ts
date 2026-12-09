/**
 * FILE: packages/server/supabase/functions/_shared/pq-check/tls-probe.ts
 * PURPOSE: Two raw TLS handshakes per host (ADR 0136), because the edge runtime's own TLS cannot
 *          say what it negotiated: Deno 2.1 uses rustls with the `ring` provider, which has no
 *          X25519MLKEM768, and Deno.connectTls returns only the ALPN protocol
 *          (radar/public-probes.ts, "TLS (certificate transparency)").
 *
 *   (a) Key exchange. A TLS 1.3 ClientHello whose supported_groups lists ONLY X25519MLKEM768
 *       (0x11EC) and whose key_share is empty (RFC 8446 §4.2.8 allows it). A server that offers
 *       the group answers a HelloRetryRequest naming 0x11EC (or a ServerHello with it); one that
 *       does not answers an alert (handshake_failure, protocol_version, ...). A closed connection
 *       with no answer is "Not checked: the server dropped the connection".
 *   (b) Certificate chain. A TLS 1.2 ClientHello with Chrome-like signature algorithms, so the
 *       server's Certificate message comes back in plaintext. Every CA certificate in it (index 1
 *       and up; the leaf may be P-256) whose SubjectPublicKeyInfo is id-ecPublicKey on prime256v1
 *       is reported. A server that speaks only TLS 1.3 encrypts its certificates: Not checked.
 *
 * Limits: a root the server does not send is not read; one address is probed per host; a
 * middlebox may answer for the server. Nothing is completed: Mushi Mushi sends no key share
 * and no Finished, reads at most MAX_READ_BYTES, and closes.
 *
 * Pure builders and parsers; I/O only through the injected `connect` and `resolve`
 * (production: Deno.connect and Deno.resolveDns, in default-deps.ts). No Deno at module scope.
 */

import { isPublicAddress, isPublicHostname } from '../public-url-guard.ts'

/** IANA TLS Supported Groups: X25519MLKEM768 (draft-ietf-tls-ecdhe-mlkem). */
export const GROUP_X25519MLKEM768 = 0x11ec
export const PROBE_TIMEOUT_MS = 5_000
const MAX_READ_BYTES = 96 * 1024

/** SHA-256("HelloRetryRequest"): a ServerHello with this random is a HelloRetryRequest (RFC 8446 §4.1.3). */
export const HRR_RANDOM = Uint8Array.from([
  0xcf, 0x21, 0xad, 0x74, 0xe5, 0x9a, 0x61, 0x11, 0xbe, 0x1d, 0x8c, 0x02, 0x1e, 0x65, 0xb8, 0x91,
  0xc2, 0xa2, 0x11, 0x16, 0x7a, 0xbb, 0x8c, 0x5e, 0x07, 0x9e, 0x09, 0xe2, 0xc8, 0xa8, 0x33, 0x9c,
])

/** Chrome's signature_algorithms, in its order. */
const SIG_ALGS = [0x0403, 0x0804, 0x0401, 0x0503, 0x0805, 0x0501, 0x0806, 0x0601]

// ── byte helpers ─────────────────────────────────────────────────────────────

function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
const u8 = (n: number) => Uint8Array.of(n & 0xff)
const u16 = (n: number) => Uint8Array.of((n >> 8) & 0xff, n & 0xff)
const u24 = (n: number) => Uint8Array.of((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff)
const vec8 = (b: Uint8Array) => cat(u8(b.length), b)
const vec16 = (b: Uint8Array) => cat(u16(b.length), b)
const list16 = (xs: number[]) => cat(...xs.map(u16))
const ext = (type: number, body: Uint8Array) => cat(u16(type), vec16(body))
const ascii = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0x7f)

function sni(host: string): Uint8Array {
  return ext(0x0000, vec16(cat(u8(0), vec16(ascii(host)))))
}

function record(handshakeType: number, body: Uint8Array): Uint8Array {
  const hs = cat(u8(handshakeType), u24(body.length), body)
  return cat(u8(22), u16(0x0301), u16(hs.length), hs)
}

export type RandomBytes = (n: number) => Uint8Array
const defaultRandom: RandomBytes = (n) => crypto.getRandomValues(new Uint8Array(n))

/** (a) TLS 1.3 only, X25519MLKEM768 only, no key share: forces the server to name its choice. */
export function buildKexClientHello(host: string, random: RandomBytes = defaultRandom): Uint8Array {
  const extensions = cat(
    sni(host),
    ext(0x000a, vec16(list16([GROUP_X25519MLKEM768]))), // supported_groups
    ext(0x000d, vec16(list16(SIG_ALGS))), // signature_algorithms
    ext(0x002b, vec8(list16([0x0304]))), // supported_versions: TLS 1.3
    ext(0x002d, vec8(u8(1))), // psk_key_exchange_modes: psk_dhe_ke
    ext(0x0033, vec16(new Uint8Array(0))), // key_share: empty client_shares
  )
  const body = cat(u16(0x0303), random(32), vec8(random(32)), vec16(list16([0x1301, 0x1302, 0x1303])), vec8(u8(0)), vec16(extensions))
  return record(1, body)
}

/** (b) TLS 1.2 (no supported_versions), Chrome-like suites and groups: the Certificate comes back in plaintext. */
export function buildChainClientHello(host: string, random: RandomBytes = defaultRandom): Uint8Array {
  const suites = [0xc02b, 0xc02f, 0xc02c, 0xc030, 0xcca9, 0xcca8, 0xc013, 0xc014, 0x009c, 0x009d, 0x002f, 0x0035]
  const extensions = cat(
    sni(host),
    ext(0x0017, new Uint8Array(0)), // extended_master_secret
    ext(0xff01, u8(0)), // renegotiation_info
    ext(0x000a, vec16(list16([0x001d, 0x0017, 0x0018]))), // x25519, P-256, P-384
    ext(0x000b, vec8(u8(0))), // ec_point_formats: uncompressed
    ext(0x000d, vec16(list16(SIG_ALGS))),
  )
  const body = cat(u16(0x0303), random(32), vec8(new Uint8Array(0)), vec16(list16(suites)), vec8(u8(0)), vec16(extensions))
  return record(1, body)
}

// ── record and handshake parsing ─────────────────────────────────────────────

export interface Records {
  /** Concatenated payloads of handshake (22) records, in order. */
  handshake: Uint8Array
  /** The first alert, if any: [level, description]. */
  alert: [number, number] | null
  /** Bytes left over that do not make a whole record. */
  partial: boolean
}

/** Split raw bytes into TLS records. */
export function parseRecords(bytes: Uint8Array): Records {
  const hs: Uint8Array[] = []
  let alert: [number, number] | null = null
  let i = 0
  while (i + 5 <= bytes.length) {
    const type = bytes[i]
    const len = (bytes[i + 3] << 8) | bytes[i + 4]
    if (i + 5 + len > bytes.length) break
    const payload = bytes.subarray(i + 5, i + 5 + len)
    if (type === 22) hs.push(payload)
    else if (type === 21 && payload.length >= 2 && !alert) alert = [payload[0], payload[1]]
    i += 5 + len
  }
  return { handshake: cat(...hs), alert, partial: i < bytes.length }
}

/** Whole handshake messages in a reassembled handshake stream (they can span records). */
export function handshakeMessages(stream: Uint8Array): Array<{ type: number; body: Uint8Array }> {
  const out: Array<{ type: number; body: Uint8Array }> = []
  let i = 0
  while (i + 4 <= stream.length) {
    const len = (stream[i + 1] << 16) | (stream[i + 2] << 8) | stream[i + 3]
    if (i + 4 + len > stream.length) break
    out.push({ type: stream[i], body: stream.subarray(i + 4, i + 4 + len) })
    i += 4 + len
  }
  return out
}

export interface ServerHelloInfo {
  retry: boolean
  /** The group in key_share: HRR's selected_group or the ServerHello's share; null when absent. */
  group: number | null
  /** supported_versions' selection, else the legacy version. */
  version: number
}

export function parseServerHello(body: Uint8Array): ServerHelloInfo | null {
  if (body.length < 38) return null
  const legacy = (body[0] << 8) | body[1]
  const random = body.subarray(2, 34)
  let i = 34
  const sid = body[i]
  i += 1 + sid
  i += 3 // cipher_suite + compression
  if (i > body.length) return null
  const retry = random.every((b, k) => b === HRR_RANDOM[k])
  let group: number | null = null
  let version = legacy
  if (i + 2 <= body.length) {
    const end = Math.min(body.length, i + 2 + ((body[i] << 8) | body[i + 1]))
    i += 2
    while (i + 4 <= end) {
      const type = (body[i] << 8) | body[i + 1]
      const len = (body[i + 2] << 8) | body[i + 3]
      const data = body.subarray(i + 4, i + 4 + len)
      if (type === 0x002b && data.length >= 2) version = (data[0] << 8) | data[1]
      if (type === 0x0033 && data.length >= 2) group = (data[0] << 8) | data[1]
      i += 4 + len
    }
  }
  return { retry, group, version }
}

export type KexOutcome =
  | { kind: 'offered'; via: 'hello_retry' | 'server_hello' }
  | { kind: 'not_offered'; why: string }
  | { kind: 'dropped' }
  | { kind: 'error'; why: string }

const ALERT_NAMES: Record<number, string> = { 40: 'handshake_failure', 47: 'illegal_parameter', 50: 'decode_error', 70: 'protocol_version', 71: 'insufficient_security', 80: 'internal_error', 109: 'missing_extension', 112: 'unrecognized_name' }

/** What the server's answer to (a) means. */
export function classifyKex(bytes: Uint8Array): KexOutcome {
  if (bytes.length === 0) return { kind: 'dropped' }
  const recs = parseRecords(bytes)
  const sh = handshakeMessages(recs.handshake).find((m) => m.type === 2)
  if (sh) {
    const info = parseServerHello(sh.body)
    if (!info) return { kind: 'error', why: 'the server answered a ServerHello Mushi Mushi could not read' }
    if (info.group === GROUP_X25519MLKEM768) return { kind: 'offered', via: info.retry ? 'hello_retry' : 'server_hello' }
    return { kind: 'not_offered', why: `the server chose group 0x${(info.group ?? 0).toString(16).padStart(4, '0')}` }
  }
  if (recs.alert) return { kind: 'not_offered', why: `the server refused with ${ALERT_NAMES[recs.alert[1]] ?? `alert ${recs.alert[1]}`}` }
  return { kind: 'error', why: 'the server answered something that is not TLS' }
}

// ── DER (just enough of X.509 to read SubjectPublicKeyInfo) ──────────────────

interface Tlv {
  tag: number
  start: number
  end: number
}

function tlv(buf: Uint8Array, off: number): Tlv | null {
  if (off + 2 > buf.length) return null
  const tag = buf[off]
  let len = buf[off + 1]
  let start = off + 2
  if (len & 0x80) {
    const n = len & 0x7f
    if (n === 0 || n > 3 || start + n > buf.length) return null
    len = 0
    for (let k = 0; k < n; k++) len = (len << 8) | buf[start + k]
    start += n
  }
  const end = start + len
  return end > buf.length ? null : { tag, start, end }
}

function children(buf: Uint8Array, parent: Tlv): Tlv[] {
  const out: Tlv[] = []
  let off = parent.start
  while (off < parent.end) {
    const t = tlv(buf, off)
    if (!t || t.end > parent.end) break
    out.push(t)
    off = t.end
  }
  return out
}

const OID_EC_PUBLIC_KEY = Uint8Array.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]) // 1.2.840.10045.2.1
const OID_PRIME256V1 = Uint8Array.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]) // 1.2.840.10045.3.1.7
const OID_RSA = Uint8Array.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]) // 1.2.840.113549.1.1.1
const OID_CN = Uint8Array.from([0x55, 0x04, 0x03]) // 2.5.4.3

const same = (buf: Uint8Array, t: Tlv, want: Uint8Array) => t.end - t.start === want.length && want.every((b, k) => buf[t.start + k] === b)

export interface CertKeyInfo {
  /** 'ec-p256', 'ec-other', 'rsa' or 'other'. */
  key: 'ec-p256' | 'ec-other' | 'rsa' | 'other'
  /** The subject's common name, when it has one. */
  subject: string | null
}

/** A DER certificate → its public key kind and subject CN; null when it does not parse. */
export function certKeyInfo(der: Uint8Array): CertKeyInfo | null {
  const cert = tlv(der, 0)
  if (!cert || cert.tag !== 0x30) return null
  const tbs = children(der, cert)[0]
  if (!tbs || tbs.tag !== 0x30) return null
  const f = children(der, tbs)
  const at = f[0]?.tag === 0xa0 ? 1 : 0 // optional [0] version
  const subject = f[at + 4]
  const spki = f[at + 5]
  if (!subject || !spki || spki.tag !== 0x30) return null
  const alg = children(der, spki)[0]
  const [oid, params] = alg ? children(der, alg) : []
  let key: CertKeyInfo['key'] = 'other'
  if (oid && same(der, oid, OID_EC_PUBLIC_KEY)) key = params && params.tag === 0x06 && same(der, params, OID_PRIME256V1) ? 'ec-p256' : 'ec-other'
  else if (oid && same(der, oid, OID_RSA)) key = 'rsa'
  let cn: string | null = null
  for (const set of children(der, subject)) {
    for (const atv of children(der, set)) {
      const [type, value] = children(der, atv)
      if (type && value && same(der, type, OID_CN)) cn = new TextDecoder().decode(der.subarray(value.start, value.end))
    }
  }
  return { key, subject: cn }
}

export type ChainOutcome =
  | { kind: 'read'; certs: number; p256Cas: string[] }
  | { kind: 'tls13_only' }
  | { kind: 'dropped' }
  | { kind: 'error'; why: string }

/** The certificate_list of a TLS 1.2 Certificate message → DER certificates, leaf first. */
export function certificateList(body: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  if (body.length < 3) return out
  const total = Math.min(body.length, 3 + ((body[0] << 16) | (body[1] << 8) | body[2]))
  let i = 3
  while (i + 3 <= total) {
    const len = (body[i] << 16) | (body[i + 1] << 8) | body[i + 2]
    if (i + 3 + len > total) break
    out.push(body.subarray(i + 3, i + 3 + len))
    i += 3 + len
  }
  return out
}

/** Whether (b) has read enough to stop: the Certificate, ServerHelloDone, or an alert. */
export function chainComplete(bytes: Uint8Array): boolean {
  const recs = parseRecords(bytes)
  if (recs.alert) return true
  return handshakeMessages(recs.handshake).some((m) => m.type === 11 || m.type === 14)
}

/** What the server's answer to (b) says about its chain. */
export function classifyChain(bytes: Uint8Array): ChainOutcome {
  if (bytes.length === 0) return { kind: 'dropped' }
  const recs = parseRecords(bytes)
  const msgs = handshakeMessages(recs.handshake)
  const cert = msgs.find((m) => m.type === 11)
  if (cert) {
    const list = certificateList(cert.body)
    if (list.length === 0) return { kind: 'error', why: 'the server sent an empty certificate list' }
    const p256Cas: string[] = []
    for (const der of list.slice(1)) {
      const info = certKeyInfo(der)
      if (info?.key === 'ec-p256') p256Cas.push(info.subject ?? 'a CA certificate')
    }
    return { kind: 'read', certs: list.length, p256Cas }
  }
  // protocol_version: the server will not speak TLS 1.2, so its certificates are encrypted.
  if (recs.alert && recs.alert[1] === 70) return { kind: 'tls13_only' }
  if (recs.alert) return { kind: 'error', why: `the server refused with ${ALERT_NAMES[recs.alert[1]] ?? `alert ${recs.alert[1]}`}` }
  return { kind: 'error', why: 'the server did not send its certificates' }
}

// ── I/O (injected) ───────────────────────────────────────────────────────────

/** Structurally Deno.Conn. */
export interface ProbeConn {
  read(p: Uint8Array): Promise<number | null>
  write(p: Uint8Array): Promise<number>
  close(): void
}
export type Connect = (address: string, port: number) => Promise<ProbeConn>
/** A records (then AAAA) for a host; throws or returns [] when there are none. */
export type Resolve = (host: string) => Promise<string[]>

export interface TlsProbeDeps {
  connect: Connect
  /** null: no DNS in this runtime; the hostname rules alone decide and the name is connected to. */
  resolve: Resolve | null
  random?: RandomBytes
  timeoutMs?: number
}

export interface HostProbe {
  host: string
  kex: KexOutcome | { kind: 'skipped'; why: string }
  chain: ChainOutcome | { kind: 'skipped'; why: string }
}

/**
 * The address to connect to: resolved once and every answer public, so a second lookup cannot
 * point the probe somewhere private (DNS rebinding). null = refused.
 */
export async function pickAddress(host: string, resolve: Resolve | null): Promise<string | null> {
  if (!isPublicHostname(host)) return null
  if (!resolve) return host
  let addrs: string[]
  try {
    addrs = await resolve(host)
  } catch {
    return null
  }
  if (addrs.length === 0 || !addrs.every(isPublicAddress)) return null
  return addrs[0]
}

/** Write a hello and read until `done` says so, the byte cap, the timeout or the server closes. */
async function exchange(deps: TlsProbeDeps, address: string, hello: Uint8Array, done: (b: Uint8Array) => boolean): Promise<Uint8Array> {
  const timeout = deps.timeoutMs ?? PROBE_TIMEOUT_MS
  let conn: ProbeConn | null = null
  let finished = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const work = (async () => {
    const c = await deps.connect(address, 443)
    // A connect that lands after the timeout is closed at once.
    if (finished) {
      c.close()
      return new Uint8Array(0)
    }
    conn = c
    await c.write(hello)
    const chunks: Uint8Array[] = []
    let total = 0
    const buf = new Uint8Array(16 * 1024)
    while (total < MAX_READ_BYTES) {
      const n = await c.read(buf)
      if (n === null || n === 0) break
      chunks.push(buf.slice(0, n))
      total += n
      if (done(cat(...chunks))) break
    }
    return cat(...chunks)
  })()
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out after 5 s')), timeout) })])
  } finally {
    finished = true
    clearTimeout(timer)
    try {
      ;(conn as ProbeConn | null)?.close()
    } catch {
      // already closed
    }
    work.catch(() => undefined)
  }
}

const errText = (err: unknown) => ((err as Error)?.message ?? String(err)).slice(0, 160)

/** Both handshakes against one host: at most 2 connections. Never rejects. */
export async function probeHost(host: string, deps: TlsProbeDeps): Promise<HostProbe> {
  const address = await pickAddress(host, deps.resolve)
  if (!address) {
    const why = 'the host did not resolve to a public address'
    return { host, kex: { kind: 'skipped', why }, chain: { kind: 'skipped', why } }
  }
  const kexDone = (b: Uint8Array) => {
    const r = parseRecords(b)
    return Boolean(r.alert) || handshakeMessages(r.handshake).some((m) => m.type === 2)
  }
  const [kex, chain] = await Promise.all([
    exchange(deps, address, buildKexClientHello(host, deps.random), kexDone).then(classifyKex, (err): KexOutcome => ({ kind: 'error', why: errText(err) })),
    exchange(deps, address, buildChainClientHello(host, deps.random), chainComplete).then(classifyChain, (err): ChainOutcome => ({ kind: 'error', why: errText(err) })),
  ])
  return { host, kex, chain }
}
