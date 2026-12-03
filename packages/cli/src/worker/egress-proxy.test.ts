/** The sandbox's way out (ADR 0087): HTTPS to listed hosts on public addresses, nothing else. */
import { describe, expect, it } from 'vitest'
import { connect } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_EGRESS_HOSTS, hostAllowed, parseConnect, privateAddress, startEgressProxy, validEgressHost } from './egress-proxy.js'

describe('the allowlist', () => {
  it('matches exact names, and *.x only below x', () => {
    const list = ['api.anthropic.com', '*.cursor.sh']
    expect(hostAllowed('api.anthropic.com', list)).toBe(true)
    expect(hostAllowed('API.Anthropic.com.', list)).toBe(true)
    expect(hostAllowed('api2.cursor.sh', list)).toBe(true)
    expect(hostAllowed('cursor.sh', list)).toBe(false)
    expect(hostAllowed('evilcursor.sh', list)).toBe(false)
    expect(hostAllowed('api.anthropic.com.evil.example', list)).toBe(false)
    expect(hostAllowed('1.2.3.4', ['1.2.3.4'])).toBe(false)
  })

  it('takes DNS names only as worker entries', () => {
    expect(validEgressHost('npm.example.com')).toBe(true)
    expect(validEgressHost('*.example.com')).toBe(true)
    for (const bad of ['*', '10.0.0.1', 'localhost', 'a b.com', 'x.com:443', 'https://x.com']) expect(validEgressHost(bad), bad).toBe(false)
  })

  it('lists no cloud metadata host by default', () => {
    for (const h of ['169.254.169.254', 'metadata.google.internal']) expect(hostAllowed(h, DEFAULT_EGRESS_HOSTS), h).toBe(false)
  })
})

describe('addresses', () => {
  it('refuses private, loopback, link-local, CGNAT and mapped forms', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip']) {
      expect(privateAddress(ip), ip).toBe(true)
    }
    for (const ip of ['1.1.1.1', '104.18.0.1', '2606:4700::1111']) expect(privateAddress(ip), ip).toBe(false)
  })

  it('takes only CONNECT to port 443', () => {
    expect(parseConnect('CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: x')).toEqual({ host: 'api.anthropic.com', port: 443 })
    expect(parseConnect('CONNECT x.com:22 HTTP/1.1')).toEqual({ refuse: 'port 22 is not allowed (only 443)' })
    expect(parseConnect('GET http://x.com/ HTTP/1.1')).toEqual({ refuse: 'only HTTPS (CONNECT) is allowed' })
    expect(parseConnect('\x16\x03\x01')).toEqual({ refuse: 'not an HTTP proxy request' })
  })
})

/** Sends one request head through the proxy's socket and returns the first line of the answer. */
function ask(socket: string, head: string): Promise<string> {
  return new Promise((done, fail) => {
    const s = connect(socket, () => s.write(head))
    s.once('data', (d) => {
      done(String(d).split('\r\n')[0]!)
      s.destroy()
    })
    s.on('error', fail)
  })
}

describe.skipIf(process.platform === 'win32')('the proxy, running', () => {
  it('answers 403 to a host off the list, to a listed name on a private address, and to plain HTTP, and counts each', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mushi-egress-'))
    const proxy = await startEgressProxy({ socket: join(dir, 'p.sock'), allow: ['good.example.com', 'inside.example.com'], resolve: async (h) => (h === 'inside.example.com' ? ['10.0.0.5'] : []) })
    try {
      expect(await ask(proxy.socket, 'CONNECT evil.example.org:443 HTTP/1.1\r\n\r\n')).toBe('HTTP/1.1 403 Forbidden')
      expect(await ask(proxy.socket, 'CONNECT inside.example.com:443 HTTP/1.1\r\n\r\n')).toBe('HTTP/1.1 403 Forbidden')
      expect(await ask(proxy.socket, 'CONNECT good.example.com:443 HTTP/1.1\r\n\r\n')).toBe('HTTP/1.1 403 Forbidden')
      expect(await ask(proxy.socket, 'GET http://good.example.com/ HTTP/1.1\r\n\r\n')).toBe('HTTP/1.1 403 Forbidden')
      expect(proxy.refusedCount()).toBe(4)
      expect(proxy.refused()).toEqual([
        'evil.example.org: not on the sandbox allowlist',
        'inside.example.com: it resolves to a private address (10.0.0.5)',
        'good.example.com: the name does not resolve',
        '?: only HTTPS (CONNECT) is allowed',
      ])
    } finally {
      await proxy.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
