/**
 * FILE: sec1214-client-ip.test.ts
 * PURPOSE: Per-IP limits and anti-abuse signals read the caller's IP the one
 *          way edge-proxy.ts clientIpOf does: Cloudflare's header, else the
 *          RIGHTMOST X-Forwarded-For hop. The leftmost hop (and X-Real-IP) is
 *          whatever the caller wrote, so before 2026-12-14 a caller could put
 *          a new value there on every request and never hit the webhook rate
 *          limits or the SDK per-IP ingest budget.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clientIp } from '../../supabase/functions/api/routes/ingest-budget.ts'

const FN = resolve(__dirname, '../../supabase/functions')

describe('the SDK per-IP ingest budget', () => {
  it('keys on the rightmost X-Forwarded-For hop, never the one the caller wrote', () => {
    const h = (o: Record<string, string>) => (n: string) => o[n]
    expect(clientIp(h({ 'x-forwarded-for': '198.51.100.1, 10.0.0.1' }))).toBe('10.0.0.1')
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.77, 10.0.0.1' }))).toBe('10.0.0.1')
    expect(clientIp(h({ 'cf-connecting-ip': '192.0.2.5', 'x-forwarded-for': '198.51.100.1' }))).toBe('192.0.2.5')
    expect(clientIp(h({ 'x-real-ip': '198.51.100.9' }))).toBeNull()
  })
})

describe('no function reads the leftmost X-Forwarded-For hop', () => {
  it('every edge function uses clientIpOf / extractClientIp instead', () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n)
        return statSync(p).isDirectory() ? walk(p) : [p]
      })
    const leftmost = /x-forwarded-for'\)\?\.split\(','\)\[0\]/i
    const offenders = walk(FN)
      .filter((p) => p.endsWith('.ts') && !/\.test\.ts$/.test(p))
      .filter((p) => leftmost.test(readFileSync(p, 'utf8')))
      .map((p) => relative(FN, p).replace(/\\/g, '/'))
    // Known, owned by other changes in this release: listed so a new site fails.
    expect(offenders.sort()).toEqual(KNOWN_LEFTMOST)
  })
})

const KNOWN_LEFTMOST: string[] = []
