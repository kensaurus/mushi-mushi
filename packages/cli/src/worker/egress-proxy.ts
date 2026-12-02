/**
 * FILE: packages/cli/src/worker/egress-proxy.ts
 * PURPOSE: The only way out of a local agent's sandbox (ADR 0087). The
 *          sandbox has no network of its own (bubblewrap --unshare-net): its
 *          programs reach the internet through HTTPS_PROXY, which a bridge in
 *          the sandbox forwards to this proxy over a unix socket.
 *
 *          The proxy takes only `CONNECT host:443` to a host on the allowlist
 *          (the model APIs, the package registries, GitHub for reading). It
 *          resolves the name itself, refuses private, loopback and link-local
 *          addresses (a cloud metadata service, the machine's own services),
 *          and connects to the address it checked, so a name that changes
 *          between check and connect cannot slip through. Everything else is
 *          answered 403, and the refusal is kept so the run's failure can say
 *          which host was blocked.
 */

import { lookup } from 'node:dns/promises'
import { isIP, connect, createServer, type Server, type Socket } from 'node:net'
import { rmSync } from 'node:fs'

/**
 * Hosts a sandboxed run may reach by default. `*.x` matches any name under x
 * (not x itself). A worker adds its own with `sandboxAllowHosts`.
 */
export const DEFAULT_EGRESS_HOSTS: readonly string[] = [
  // Claude Code: the API and its sign-in.
  'api.anthropic.com',
  'claude.ai',
  'platform.claude.com',
  'console.anthropic.com',
  // Cursor CLI.
  'cursor.com',
  '*.cursor.com',
  '*.cursor.sh',
  // Package registries.
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'repo.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'proxy.golang.org',
  'sum.golang.org',
  'index.crates.io',
  'static.crates.io',
  // GitHub, for reading: git dependencies and release downloads. No credential reaches the sandbox.
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
  'release-assets.githubusercontent.com',
]

const HOST_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/

/** @internal Exported for tests. A worker.json host entry: a DNS name, optionally `*.`-prefixed; nothing else. */
export function validEgressHost(entry: string): boolean {
  return entry.length <= 253 && HOST_RE.test(entry.toLowerCase())
}

/** @internal Exported for tests. Whether `host` is on the list. Exact names, and `*.x` for names under x. */
export function hostAllowed(host: string, list: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (!h || isIP(h)) return false
  return list.some((e) => {
    const entry = e.toLowerCase()
    return entry.startsWith('*.') ? h.endsWith(entry.slice(1)) && h.length > entry.length - 1 : h === entry
  })
}

/** @internal Exported for tests. Addresses a sandboxed run must never reach: private, loopback, link-local, CGNAT, multicast, reserved. */
export function privateAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number]
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    )
  }
  if (v === 6) {
    const s = ip.toLowerCase()
    if (s === '::' || s === '::1') return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
    if (mapped) return privateAddress(mapped[1]!)
    return /^(?:fc|fd|fe[89ab]|ff)/.test(s) || s.startsWith('64:ff9b:') || s.startsWith('2001:db8')
  }
  return true
}

/** @internal Exported for tests. The CONNECT target of a request head, or why it is refused. */
export function parseConnect(head: string): { host: string; port: number } | { refuse: string } {
  const line = head.split('\r\n')[0] ?? ''
  const m = /^CONNECT ([^\s:]+|\[[0-9a-fA-F:]+\]):(\d{1,5}) HTTP\/1\.[01]$/.exec(line)
  if (!m) return { refuse: /^[A-Z]+ /.test(line) ? 'only HTTPS (CONNECT) is allowed' : 'not an HTTP proxy request' }
  const port = Number(m[2])
  if (port !== 443) return { refuse: `port ${port} is not allowed (only 443)` }
  return { host: m[1]!.replace(/^\[|\]$/g, ''), port }
}

export interface EgressProxy {
  /** The unix socket the sandbox bridge connects to. */
  socket: string
  /** The last refusals, newest last: "host: why". */
  refused: () => string[]
  /** How many connections it refused since it started. */
  refusedCount: () => number
  close: () => Promise<void>
}

const HEAD_MAX = 8192
const REFUSED_KEEP = 20

/** Start the proxy on a unix socket. `resolve` is injectable for tests. */
export function startEgressProxy(o: {
  socket: string
  allow: readonly string[]
  resolve?: (host: string) => Promise<string[]>
  log?: (line: string) => void
}): Promise<EgressProxy> {
  const resolveHost = o.resolve ?? (async (h: string) => (await lookup(h, { all: true, verbatim: true })).map((a) => a.address))
  const refused: string[] = []
  let refusedTotal = 0
  const refuse = (sock: Socket, host: string, why: string) => {
    refusedTotal++
    refused.push(`${host}: ${why}`)
    if (refused.length > REFUSED_KEEP) refused.shift()
    o.log?.(`sandbox: blocked a connection to ${host} (${why})`)
    sock.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nThe Mushi sandbox does not allow ${host}: ${why}.\n`)
  }
  const server: Server = createServer((client) => {
    client.on('error', () => client.destroy())
    let buf = Buffer.alloc(0)
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d])
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) {
        if (buf.length > HEAD_MAX) refuse(client, '?', 'request head too long')
        return
      }
      client.off('data', onData)
      client.pause()
      const rest = buf.subarray(end + 4)
      const target = parseConnect(buf.subarray(0, end).toString('latin1'))
      if ('refuse' in target) return refuse(client, '?', target.refuse)
      const { host, port } = target
      if (!hostAllowed(host, o.allow)) return refuse(client, host, 'not on the sandbox allowlist')
      resolveHost(host)
        .then((addrs) => {
          if (addrs.length === 0) return refuse(client, host, 'the name does not resolve')
          const bad = addrs.find(privateAddress)
          if (bad) return refuse(client, host, `it resolves to a private address (${bad})`)
          const upstream = connect({ host: addrs[0]!, port })
          upstream.on('error', () => client.destroy())
          upstream.once('connect', () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
            if (rest.length) upstream.write(rest)
            client.pipe(upstream)
            upstream.pipe(client)
            client.resume()
          })
          client.on('close', () => upstream.destroy())
        })
        .catch(() => refuse(client, host, 'the name does not resolve'))
    }
    client.on('data', onData)
  })
  rmSync(o.socket, { force: true })
  return new Promise((resolveStart, reject) => {
    server.once('error', reject)
    server.listen(o.socket, () => {
      server.off('error', reject)
      server.unref()
      resolveStart({
        socket: o.socket,
        refused: () => [...refused],
        refusedCount: () => refusedTotal,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done())
            rmSync(o.socket, { force: true })
          }),
      })
    })
  })
}
