/**
 * FILE: packages/server/supabase/functions/_shared/console-page-url.ts
 * PURPOSE: Where the console lives, and the console page the server sends a
 *          person to (CLI sign-in approval, MCP OAuth consent, links in
 *          email, Slack and PR comments).
 *
 * Mushi Cloud serves the console on its own origin, DEFAULT_CONSOLE_URL
 * (ADR 0091). It used to live at https://kensaur.us/mushi-mushi/admin, an
 * origin shared with other apps. That legacy address now only clears old
 * browser storage and forwards to the console's own origin, so a configured
 * value that still names it is rewritten here (canonicalConsoleUrl) instead
 * of sending people through the extra hop.
 *
 * Self-hosted with ADMIN_BASE_URL set: <ADMIN_BASE_URL>/<page>.
 * Mushi Cloud: <MUSHI_CONSOLE_URL or DEFAULT_CONSOLE_URL>/<page>. ADMIN_BASE_URL
 * is not used for the sign-in pages on Cloud, so a wrong value can never send
 * a CLI device code or an MCP consent to another host.
 */

import { instanceMode, type InstanceMode } from './instance-mode.ts'

/** The console's own origin on Mushi Cloud. Nothing else is served on it. */
export const DEFAULT_CONSOLE_URL = 'https://mushi.kensaur.us'

/** Where the console used to live, on the origin it shared with other apps. */
export const LEGACY_CONSOLE_URLS: readonly string[] = [
  'https://kensaur.us/mushi-mushi/admin',
  'https://www.kensaur.us/mushi-mushi/admin',
]

/**
 * A configured console URL (a base or a full page URL), cleaned:
 *   - not an http(s) URL → null;
 *   - on the legacy shared-origin path → the same page on DEFAULT_CONSOLE_URL;
 *   - otherwise unchanged, without trailing slashes.
 */
export function canonicalConsoleUrl(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!/^https?:\/\//i.test(v)) return null
  try {
    new URL(v)
  } catch {
    return null
  }
  for (const legacy of LEGACY_CONSOLE_URLS) {
    if (v === legacy || v.startsWith(`${legacy}/`) || v.startsWith(`${legacy}?`) || v.startsWith(`${legacy}#`)) {
      return `${DEFAULT_CONSOLE_URL}${v.slice(legacy.length)}`.replace(/\/+$/, '')
    }
  }
  return v.replace(/\/+$/, '')
}

/** The first configured value that is a usable console URL, else DEFAULT_CONSOLE_URL. */
export function consoleBase(...candidates: Array<string | null | undefined>): string {
  for (const c of candidates) {
    const v = canonicalConsoleUrl(c)
    if (v) return v
  }
  return DEFAULT_CONSOLE_URL
}

export function consolePageUrlFrom(
  input: { mode: InstanceMode; adminBaseUrl?: string | null; consoleUrl?: string | null },
  page: string,
): string {
  const path = page.replace(/^\/+/, '')
  if (input.mode === 'self-hosted') {
    const base = (input.adminBaseUrl ?? '').trim().replace(/\/+$/, '')
    if (/^https?:\/\//.test(base)) return `${base}/${path}`
  }
  return `${consoleBase(input.consoleUrl)}/${path}`
}

export function consolePageUrl(page: string): string {
  return consolePageUrlFrom(
    {
      mode: instanceMode(),
      adminBaseUrl: Deno.env.get('ADMIN_BASE_URL'),
      consoleUrl: Deno.env.get('MUSHI_CONSOLE_URL'),
    },
    page,
  )
}
