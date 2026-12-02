/**
 * FILE: packages/server/supabase/functions/_shared/native-config/tarball.ts
 * PURPOSE: Fetch one published npm package version and keep the few files
 *          plugin-facts.ts reads (ADR 0086). No node_modules and no clone of
 *          the plugin's repo: the registry's own tarball is the source.
 *
 *   1. GET registry.npmjs.org/<name>/<version> for dist.tarball and
 *      dist.integrity (only the package name and version leave Mushi).
 *   2. GET the tarball (capped), check its sha512 against dist.integrity.
 *   3. Gunzip with DecompressionStream and walk the ustar entries (512-byte
 *      headers, the 155-byte prefix field, pax `path` and GNU long names).
 *   4. Keep only native sources, .d.ts, JS and package.json, each capped.
 *
 * Uses only web globals (fetch, crypto.subtle, DecompressionStream,
 * TextDecoder), so Deno and vitest run it unchanged.
 */

import { wantedPackageFile, type PackageFile } from './plugin-facts.ts'

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export const REGISTRY = 'https://registry.npmjs.org'
export const MAX_TARBALL_BYTES = 15 * 1024 * 1024
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024
const MAX_FILE_BYTES = 512 * 1024
const MAX_KEPT_BYTES = 12 * 1024 * 1024

export class TarballError extends Error {}

const NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function registryVersionUrl(name: string, version: string): string {
  if (!NAME_RE.test(name) || !VERSION_RE.test(version)) throw new TarballError(`not an npm name@version: ${name}@${version}`)
  return `${REGISTRY}/${name.replaceAll('/', '%2f')}/${encodeURIComponent(version)}`
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const len = Number(res.headers.get('content-length') ?? '0')
  if (len > max) throw new TarballError(`the tarball is ${len} bytes, over the ${max} byte cap`)
  if (!res.body) return new Uint8Array(await res.arrayBuffer())
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => {})
      throw new TarballError(`the download passed the ${max} byte cap`)
    }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.byteLength
  }
  return out
}

function b64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** True when `bytes` matches an SRI string (`sha512-…`, `sha1-…` not trusted). */
export async function integrityMatches(bytes: Uint8Array, integrity: string): Promise<boolean> {
  for (const part of integrity.trim().split(/\s+/)) {
    const m = /^sha(512|384|256)-(.+)$/.exec(part)
    if (!m) continue
    const digest = new Uint8Array(await crypto.subtle.digest(`SHA-${m[1]}`, bytes))
    if (b64(digest) === m[2]) return true
  }
  return false
}

export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return readCapped(new Response(stream), MAX_UNPACKED_BYTES)
}

function cstr(buf: Uint8Array, off: number, len: number): string {
  let end = off
  while (end < off + len && buf[end] !== 0) end++
  return new TextDecoder().decode(buf.subarray(off, end))
}

/** pax extended header records: "<len> key=value\n". */
function paxPath(data: Uint8Array): string | null {
  const text = new TextDecoder().decode(data)
  for (const line of text.split('\n')) {
    const m = /^\d+ path=(.*)$/.exec(line)
    if (m) return m[1]
  }
  return null
}

/** Regular files in a tar archive, `package/` prefix removed, filtered by `want`. */
export function untar(tar: Uint8Array, want: (path: string) => boolean = wantedPackageFile): PackageFile[] {
  const files: PackageFile[] = []
  let off = 0
  let kept = 0
  let longName: string | null = null
  const decoder = new TextDecoder('utf-8', { fatal: false })
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512)
    if (header.every((b) => b === 0)) break
    const name = cstr(header, 0, 100)
    const size = parseInt(cstr(header, 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const prefix = cstr(header, 345, 155)
    const dataStart = off + 512
    const data = tar.subarray(dataStart, dataStart + size)
    off = dataStart + Math.ceil(size / 512) * 512
    if (!Number.isFinite(size) || size < 0) break
    if (type === 'x') {
      longName = paxPath(data)
      continue
    }
    if (type === 'L') {
      longName = cstr(data, 0, data.length)
      continue
    }
    if (type === 'g') continue
    const full = longName ?? (prefix ? `${prefix}/${name}` : name)
    longName = null
    if (type !== '0' && type !== '\0' && type !== '7') continue
    const path = full.replace(/^[^/]+\//, '')
    if (!path || path.includes('..') || !want(path) || size > MAX_FILE_BYTES) continue
    if (kept + size > MAX_KEPT_BYTES) break
    kept += size
    files.push({ path, text: decoder.decode(data) })
  }
  return files
}

export interface FetchedPackage {
  files: PackageFile[]
  tarballBytes: number
}

/** Fetch name@version from the public npm registry and keep the files plugin-facts reads. */
export async function fetchPackageFiles(name: string, version: string, fetcher: Fetcher): Promise<FetchedPackage> {
  const metaRes = await fetcher(registryVersionUrl(name, version), { headers: { accept: 'application/json' } })
  if (metaRes.status === 404) throw new TarballError(`${name}@${version} is not on the public npm registry`)
  if (!metaRes.ok) throw new TarballError(`the npm registry answered ${metaRes.status} for ${name}@${version}`)
  const meta = JSON.parse(new TextDecoder().decode(await readCapped(metaRes, 2 * 1024 * 1024))) as { dist?: { tarball?: string; integrity?: string } }
  const tarballUrl = meta.dist?.tarball
  const integrity = meta.dist?.integrity
  if (!tarballUrl || !tarballUrl.startsWith(`${REGISTRY}/`)) throw new TarballError(`${name}@${version} has no tarball on the public registry`)
  if (!integrity) throw new TarballError(`${name}@${version} has no sha512 integrity`)
  const res = await fetcher(tarballUrl)
  if (!res.ok) throw new TarballError(`the npm registry answered ${res.status} for the ${name}@${version} tarball`)
  const gz = await readCapped(res, MAX_TARBALL_BYTES)
  if (!(await integrityMatches(gz, integrity))) throw new TarballError(`the ${name}@${version} tarball does not match its published integrity`)
  return { files: untar(await gunzip(gz), (path) => wantedPackageFile(path, name)), tarballBytes: gz.byteLength }
}
