/**
 * FILE: apps/admin/src/lib/safePath.ts
 * PURPOSE: A request path for error reports. Parameter names stay, values go:
 *          an invitation, a Slack link and a sign-in approval carry a one-time
 *          token there, which must not reach Sentry. It also keeps one broken
 *          route in one issue, not one per token.
 */
export function safePath(path: string): string {
  const at = path.indexOf('?')
  if (at === -1) return path
  const names = [...new Set(path.slice(at + 1).split('#')[0].split('&').map((pair) => pair.split('=')[0]).filter(Boolean))]
  return names.length ? `${path.slice(0, at)}?${names.map((name) => `${name}=…`).join('&')}` : path.slice(0, at)
}
