// ──────────────────────────────────────────────────────────────────────────
// SigV4 helpers (S3-compatible)
// Implemented inline to avoid pulling in @aws-sdk/* on the Edge Function
// runtime (each AWS SDK package is ~300KB+ at cold start).
// ──────────────────────────────────────────────────────────────────────────

export async function sigV4(
  opts: { region: string; accessKey: string; secretKey: string },
  method: string,
  url: string,
  extraHeaders: Record<string, string>,
  body: Uint8Array | undefined = undefined,
): Promise<Record<string, string>> {
  const u = new URL(url)
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = body ? await sha256Hex(body) : await sha256Hex(new Uint8Array())

  const headers: Record<string, string> = {
    Host: u.host,
    'x-amz-date': amzDate,
    ...extraHeaders,
  }
  if (!headers['x-amz-content-sha256']) headers['x-amz-content-sha256'] = payloadHash

  const sortedHeaders = Object.entries(headers).sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
  const canonicalHeaders = sortedHeaders.map(([k, v]) => `${k.toLowerCase()}:${v.trim()}\n`).join('')
  const signedHeaders = sortedHeaders.map(([k]) => k.toLowerCase()).join(';')

  const canonicalRequest = [
    method,
    encodePath(u.pathname),
    u.search.replace(/^\?/, ''),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credScope = `${dateStamp}/${opts.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credScope, await sha256Hex(new TextEncoder().encode(canonicalRequest))].join('\n')

  const signingKey = await deriveSigningKey(opts.secretKey, dateStamp, opts.region, 's3')
  const signature = bufToHex(await hmac(signingKey, stringToSign))

  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${credScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

export async function presignGet(
  opts: { region: string; accessKey: string; secretKey: string },
  url: string,
  ttlSecs: number,
): Promise<string> {
  const u = new URL(url)
  const now = new Date()
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const credScope = `${dateStamp}/${opts.region}/s3/aws4_request`

  const params = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${opts.accessKey}/${credScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(ttlSecs),
    'X-Amz-SignedHeaders': 'host',
  })
  const canonicalQs = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')

  const canonicalRequest = [
    'GET',
    encodePath(u.pathname),
    canonicalQs,
    `host:${u.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')

  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credScope, await sha256Hex(new TextEncoder().encode(canonicalRequest))].join('\n')
  const key = await deriveSigningKey(opts.secretKey, dateStamp, opts.region, 's3')
  const signature = bufToHex(await hmac(key, stringToSign))
  return `${u.origin}${u.pathname}?${canonicalQs}&X-Amz-Signature=${signature}`
}

function encodePath(path: string): string {
  return path.split('/').map((s) => encodeURIComponent(s)).join('/').replace(/%2F/g, '/')
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', ownedArrayBuffer(data))
  return bufToHex(buf)
}

function bufToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const keyData = key instanceof ArrayBuffer ? key : ownedArrayBuffer(key)
  const k = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg))
}

export function ownedArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  return copy.buffer
}

async function deriveSigningKey(secret: string, date: string, region: string, service: string): Promise<ArrayBuffer> {
  const kDate = await hmac(new TextEncoder().encode(`AWS4${secret}`), date)
  const kRegion = await hmac(kDate, region)
  const kService = await hmac(kRegion, service)
  return hmac(kService, 'aws4_request')
}
