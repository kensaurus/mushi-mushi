/**
 * Build npm-style tarballs in memory for the native config tests (ADR 0086):
 * ustar entries under `package/`, gzipped, with an SRI sha512 like the
 * registry's dist.integrity.
 */

import type { PackageFile } from '../../../supabase/functions/_shared/native-config/plugin-facts.ts'

function header(name: string, size: number, type: string): Uint8Array {
  const h = new Uint8Array(512)
  const enc = new TextEncoder()
  h.set(enc.encode(name.slice(0, 100)), 0)
  h.set(enc.encode('0000644\0'), 100)
  h.set(enc.encode(size.toString(8).padStart(11, '0') + '\0'), 124)
  h[156] = type.charCodeAt(0)
  h.set(enc.encode('ustar\0'), 257)
  return h
}

export function tarOf(entries: Array<{ name: string; text: string; type?: string }>): Uint8Array {
  const parts: Uint8Array[] = []
  for (const e of entries) {
    const body = new TextEncoder().encode(e.text)
    parts.push(header(e.name, body.length, e.type ?? '0'), body, new Uint8Array((512 - (body.length % 512)) % 512))
  }
  parts.push(new Uint8Array(1024))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
}

export async function sri(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes))
  return `sha512-${btoa(String.fromCharCode(...d))}`
}

export async function fakePackageTarball(files: PackageFile[]): Promise<Uint8Array> {
  return gzip(tarOf(files.map((f) => ({ name: `package/${f.path}`, text: f.text }))))
}

