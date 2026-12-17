import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertEndpoint, firstEndpoint, insecureEndpointReason, normalizeEndpoint, resolveCloudEndpoint } from './endpoint.js'

describe('firstEndpoint', () => {
  it('skips a blank env value so a saved self-hosted endpoint still wins over Cloud', () => {
    expect(firstEndpoint(undefined, '', 'https://self.example/api')).toBe('https://self.example/api')
    expect(firstEndpoint(undefined, '   ', 'https://self.example/api')).toBe('https://self.example/api')
  })

  it('keeps flag → env → saved precedence and trims', () => {
    expect(firstEndpoint(' https://flag.example ', 'https://env.example', 'https://saved.example')).toBe('https://flag.example')
    expect(firstEndpoint(undefined, 'https://env.example', 'https://saved.example')).toBe('https://env.example')
  })

  it('returns undefined when every candidate is blank', () => {
    expect(firstEndpoint(undefined, '', '  ')).toBeUndefined()
  })
})

describe('assertEndpoint', () => {
  it('accepts https URLs', () => {
    expect(assertEndpoint('https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api')).toBe('https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api')
  })

  it('strips trailing path slashes', () => {
    expect(assertEndpoint('https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api/')).toBe('https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api')
  })

  it('preserves non-root pathnames', () => {
    expect(assertEndpoint('https://example.com/mushi')).toBe('https://example.com/mushi')
  })

  it('accepts http://localhost for local dev', () => {
    expect(assertEndpoint('http://localhost:3000')).toBe('http://localhost:3000')
  })

  it('accepts http://127.0.0.1', () => {
    expect(assertEndpoint('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
  })

  it('accepts http:// to this machine only: localhost, *.localhost, 127.0.0.0/8, [::1]', () => {
    expect(assertEndpoint('http://[::1]:54321/functions/v1/api')).toBe('http://[::1]:54321/functions/v1/api')
    expect(assertEndpoint('http://127.0.0.2:8080')).toBe('http://127.0.0.2:8080')
    expect(assertEndpoint('http://mushi.localhost:3000')).toBe('http://mushi.localhost:3000')
    expect(assertEndpoint('http://LOCALHOST.:3000')).toBe('http://localhost.:3000')
  })

  it.each(['http://mushi.local', 'http://localhost.evil.test', 'http://127.0.0.1.nip.io', 'http://192.168.1.10:54321', 'http://[::2]', 'ftp://localhost'])(
    'rejects %s: plain http:// to another machine, or another scheme',
    (url) => {
      expect(() => assertEndpoint(url)).toThrow(/must use https/)
      expect(insecureEndpointReason(url)).toMatch(/must use https/)
    },
  )

  it('rejects http:// for non-local hosts', () => {
    expect(() => assertEndpoint('http://evil.com')).toThrow(/must use https/)
  })

  it('rejects garbage input', () => {
    expect(() => assertEndpoint('not a url')).toThrow(/Invalid endpoint URL/)
  })
})

describe('normalizeEndpoint', () => {
  it('throws when undefined — no silent dead-host fallback', () => {
    expect(() => normalizeEndpoint(undefined)).toThrow(/No API endpoint configured/)
  })

  it('throws when empty string', () => {
    expect(() => normalizeEndpoint('')).toThrow(/No API endpoint configured/)
  })

  it('strips trailing slashes', () => {
    expect(normalizeEndpoint('https://example.com/')).toBe('https://example.com')
    expect(normalizeEndpoint('https://example.com////')).toBe('https://example.com')
  })
})

describe('resolveCloudEndpoint', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('refuses a plain http:// endpoint to another machine, from a flag or the environment', () => {
    expect(() => resolveCloudEndpoint('http://api.example.com')).toThrow(/must use https/)
    vi.stubEnv('MUSHI_API_ENDPOINT', 'http://api.example.com')
    expect(() => resolveCloudEndpoint()).toThrow(/must use https/)
  })

  it('keeps https:// and this machine', () => {
    expect(resolveCloudEndpoint('https://self.example/functions/v1/api')).toBe('https://self.example/functions/v1/api')
    expect(resolveCloudEndpoint('http://localhost:54321/functions/v1/api')).toBe('http://localhost:54321/functions/v1/api')
  })
})
