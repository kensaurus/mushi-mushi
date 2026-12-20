// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * Where the Action may send its API key: an https:// endpoint, or plain
 * http:// to the runner itself (localhost, 127.0.0.0/8, [::1]). Plain http://
 * to a machine on the private network (RFC 1918, *.local, host.docker.internal)
 * needs MUSHI_ALLOW_INSECURE_HTTP=1 in the job's env and warns; plain http:// to
 * a public host is always refused. The same rule as the CLI
 * (packages/cli/src/endpoint.ts insecureEndpointReason) and the MCP server
 * (packages/mcp/src/stdio-config.ts endpointKeySafety); this package bundles
 * on its own, so it keeps its own copy.
 */

/** This machine, by name or address. Only `localhost` itself by name. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'localhost' || host === '[::1]') return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  return !!v4 && v4[1] === '127' && v4.slice(1).every((o) => Number(o) <= 255)
}

/** A machine on the private network: RFC 1918 IPv4, `*.local` or `host.docker.internal`. */
function privateNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'host.docker.internal' || host.endsWith('.local')) return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!v4 || !v4.slice(1).every((o) => Number(o) <= 255)) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

/**
 * Why the key may not be sent to `url`, or null when it may. `warning` is set
 * when MUSHI_ALLOW_INSECURE_HTTP=1 lets it go over plain http:// to a
 * private-network address.
 */
export function insecureEndpointReason(
  url: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { reason: string | null; warning: string | null } {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { reason: `api-endpoint is not a URL: ${JSON.stringify(url.slice(0, 200))}`, warning: null }
  }
  if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHost(u.hostname))) return { reason: null, warning: null }
  const lan = u.protocol === 'http:' && privateNetworkHost(u.hostname)
  if (lan && env.MUSHI_ALLOW_INSECURE_HTTP === '1') {
    return { reason: null, warning: `Sending the API key to ${u.host} over plain http:// (MUSHI_ALLOW_INSECURE_HTTP=1); anyone on that network can read it.` }
  }
  return {
    reason:
      `api-endpoint must use https:// (got ${u.protocol}//${u.host}): the API key would travel unencrypted. ` +
      'Plain http:// works only for the runner itself (localhost, 127.0.0.1, [::1])' +
      (lan ? ', or for this private-network address with MUSHI_ALLOW_INSECURE_HTTP=1 in the job env.' : '. Put the server behind https://.'),
    warning: null,
  }
}
