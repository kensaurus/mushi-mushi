// SPDX-License-Identifier: MIT
import { createServer } from 'node:net'
import { describe, expect, it } from 'vitest'
import { agentMissing, agentSignIn, inTyped, moreThanZero, mustAnswer, plainError, SignedOutError, typedAs, viewportNames, webAddress, wholeNumber } from './plain-errors.js'

describe('option values', () => {
  it('gives an address the scheme a person leaves out', () => {
    expect(webAddress('localhost:5173')).toBe('http://localhost:5173')
    expect(webAddress('127.0.0.1:3000/app?x=1')).toBe('http://127.0.0.1:3000/app?x=1')
    expect(webAddress('192.168.1.20')).toBe('http://192.168.1.20')
    expect(webAddress('example.com/admin')).toBe('https://example.com/admin')
    expect(webAddress('https://example.com/')).toBe('https://example.com/')
  })

  it('refuses what is no web address', () => {
    for (const v of ['foo', '', '/admin', 'file:///c:/x.html', 'C:\\my app', 'my app.com', 'http://']) expect(() => webAddress(v), v).toThrow('http://localhost:5173')
  })

  it('refuses a number that would check nothing', () => {
    expect(wholeNumber(1)('15')).toBe('15')
    for (const v of ['abc', '0', '-1', '1.5', '']) expect(() => wholeNumber(1)(v), v).toThrow('1 or more')
    expect(() => wholeNumber(0, 65535)('70000')).toThrow('from 0 to 65535')
    expect(moreThanZero('0.5')).toBe('0.5')
    expect(() => moreThanZero('soon')).toThrow('above 0')
  })

  it('refuses a page size it does not know: the audit then looked at nothing and called it clean', () => {
    expect(viewportNames('Desktop, phone')).toBe('desktop,phone')
    for (const v of ['tablet', 'desktop,tablet', '']) expect(() => viewportNames(v), v).toThrow('desktop, phone')
  })
})

describe('the next command, as the person types it', () => {
  it('follows how the tool was started', () => {
    expect(typedAs({})).toBe('mushi-ux')
    expect(typedAs({ npm_command: 'exec' })).toBe('npx @mushi-mushi/ux')
    expect(typedAs({ npm_command: 'exec', MUSHI_UX_TYPED_AS: 'mushi ux' })).toBe('mushi ux')
    expect(typedAs({ MUSHI_UX_TYPED_AS: 'rm -rf' })).toBe('mushi-ux')
  })

  it('changes commands and leaves branches, paths and package names alone', () => {
    expect(inTyped('Run `mushi-ux login --url x`.', 'mushi ux')).toBe('Run `mushi ux login --url x`.')
    expect(inTyped('branch mushi-ux/20261230 in .worktrees/mushi-ux now', 'mushi ux')).toBe('branch mushi-ux/20261230 in .worktrees/mushi-ux now')
  })
})

describe('mustAnswer', () => {
  it('says the app is not running, before a browser opens, and lets a running one through', async () => {
    const server = createServer((s) => s.destroy())
    const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as { port: number }).port)))
    await expect(mustAnswer(`http://127.0.0.1:${port}/app`)).resolves.toBeUndefined()
    await new Promise((r) => server.close(r))
    await expect(mustAnswer(`http://127.0.0.1:${port}/app`)).rejects.toThrow(`Nothing is running at http://127.0.0.1:${port}. Start your app first`)
  })

  it('leaves any other address to the browser, which knows about proxies', async () => {
    await expect(mustAnswer('https://no-such-host.invalid')).resolves.toBeUndefined()
  })
})

describe('plainError', () => {
  it('turns browser errors into what to do', () => {
    expect(plainError(new Error('page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:5173/\nCall log:\n  - navigating'))).toMatch(/^Nothing is running at http:\/\/localhost:5173\./)
    expect(plainError(new Error('page.goto: net::ERR_NAME_NOT_RESOLVED at https://exmaple.test/'))).toMatch(/^Nothing answers at https:\/\/exmaple\.test\./)
    expect(plainError(new Error('page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://localhost:3000/'))).toContain('does not trust the certificate')
    expect(plainError(new Error("browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at C:\\x\nRun \"npx playwright install chrome\""))).toContain('--channel chromium')
    expect(plainError(new Error('browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory.'))).toContain('open in another window')
    expect(plainError(new Error('page.goto: Timeout 60000ms exceeded.\nCall log:\n  - navigating to "https://slow.test/", waiting until "domcontentloaded"'))).toContain('https://slow.test/ did not open within 60 seconds')
  })

  it('names the address behind "fetch failed"', () => {
    expect(plainError(new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND', hostname: 'api.test' }) }))).toMatch(/^Could not reach api\.test \(ENOTFOUND\)\./)
    expect(plainError(new TypeError('fetch failed'))).toMatch(/^Could not reach the server\./)
  })

  it('drops boxes, colours and call logs, and keeps a plain message whole', () => {
    expect(plainError(new Error('browserContext.newPage: \u001b[31mBroken\u001b[0m\n╔═══╗\n║ x ║'))).toBe('browserContext.newPage: Broken')
    expect(plainError(new Error('One line.\nAnd a second.'))).toBe('One line.\nAnd a second.')
    expect(plainError('text')).toBe('text')
  })

  it('names the sign-in command when the app shows its sign-in form', () => {
    expect(plainError(new SignedOutError('https://app.test/admin'))).toContain('`mushi-ux login --url https://app.test`')
  })
})

describe('an agent that cannot answer', () => {
  it('is known to be missing, in any language of Windows, or signed out', () => {
    expect(agentMissing('cursor-agent', '', 'ENOENT')).toContain('https://cursor.com/cli')
    expect(agentMissing('cursor-agent', "'cursor-agent' は、内部コマンドまたは外部コマンドとして認識されていません。")).toContain('not installed')
    expect(agentSignIn('claude', 'Not logged in · Please run /login')).toContain('not signed in')
    expect(agentMissing('cursor-agent', 'rate limit reached')).toBeNull()
    expect(agentSignIn('cursor-agent', 'rate limit reached')).toBe('')
  })
})
