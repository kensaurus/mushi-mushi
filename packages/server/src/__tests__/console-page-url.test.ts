/**
 * The console page the server links to (CLI sign-in approval, MCP consent):
 * a self-host's own console when ADMIN_BASE_URL is set, otherwise Mushi
 * Cloud's console on its own origin (ADR 0091). The old shared-origin path
 * (kensaur.us/mushi-mushi/admin) is rewritten to the console's own origin
 * wherever it is still configured.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONSOLE_URL,
  canonicalConsoleUrl,
  consoleBase,
  consolePageUrlFrom,
} from '../../supabase/functions/_shared/console-page-url.ts'

describe('consolePageUrlFrom', () => {
  it('a self-host with ADMIN_BASE_URL sends people to its own console', () => {
    expect(consolePageUrlFrom({ mode: 'self-hosted', adminBaseUrl: 'http://localhost:6464/' }, 'cli-auth?code=AB12')).toBe('http://localhost:6464/cli-auth?code=AB12')
    expect(consolePageUrlFrom({ mode: 'self-hosted', adminBaseUrl: 'https://ops.example.com/mushi' }, '/mcp-auth?txn=1')).toBe('https://ops.example.com/mushi/mcp-auth?txn=1')
  })
  it('Mushi Cloud uses the console origin, whatever ADMIN_BASE_URL says', () => {
    expect(DEFAULT_CONSOLE_URL).toBe('https://mushi.kensaur.us')
    expect(consolePageUrlFrom({ mode: 'hosted', adminBaseUrl: 'https://elsewhere.example.com' }, 'cli-auth?code=X')).toBe('https://mushi.kensaur.us/cli-auth?code=X')
    expect(consolePageUrlFrom({ mode: 'hosted' }, 'mcp-auth?txn=1')).toBe('https://mushi.kensaur.us/mcp-auth?txn=1')
  })
  it('never builds a sign-in page on the shared kensaur.us origin', () => {
    for (const consoleUrl of [undefined, 'https://kensaur.us/mushi-mushi/admin', 'https://kensaur.us/mushi-mushi/admin/']) {
      const url = new URL(consolePageUrlFrom({ mode: 'hosted', consoleUrl }, 'cli-auth?code=X'))
      expect(url.origin).toBe('https://mushi.kensaur.us')
      expect(url.pathname).toBe('/cli-auth')
    }
  })
  it('a self-host without ADMIN_BASE_URL (or with a non-URL) falls back to the Cloud console', () => {
    expect(consolePageUrlFrom({ mode: 'self-hosted' }, 'cli-auth?code=X')).toBe('https://mushi.kensaur.us/cli-auth?code=X')
    expect(consolePageUrlFrom({ mode: 'self-hosted', adminBaseUrl: 'javascript:alert(1)' }, 'x')).toBe('https://mushi.kensaur.us/x')
  })
})

describe('canonicalConsoleUrl', () => {
  it('moves the legacy shared-origin path to the console origin, keeping the page', () => {
    expect(canonicalConsoleUrl('https://kensaur.us/mushi-mushi/admin')).toBe('https://mushi.kensaur.us')
    expect(canonicalConsoleUrl('https://kensaur.us/mushi-mushi/admin/billing/success')).toBe('https://mushi.kensaur.us/billing/success')
    expect(canonicalConsoleUrl('https://www.kensaur.us/mushi-mushi/admin/billing?status=ok')).toBe('https://mushi.kensaur.us/billing?status=ok')
  })
  it('leaves other consoles alone and rejects non-URLs', () => {
    expect(canonicalConsoleUrl('https://ops.example.com/mushi/')).toBe('https://ops.example.com/mushi')
    expect(canonicalConsoleUrl('https://kensaur.us/mushi-mushi/administrator')).toBe('https://kensaur.us/mushi-mushi/administrator')
    expect(canonicalConsoleUrl('javascript:alert(1)')).toBeNull()
    expect(canonicalConsoleUrl('')).toBeNull()
  })
  it('consoleBase takes the first usable value, else the Cloud console', () => {
    expect(consoleBase(undefined, 'not a url', 'https://ops.example.com/')).toBe('https://ops.example.com')
    expect(consoleBase(undefined, null)).toBe('https://mushi.kensaur.us')
    expect(consoleBase('https://kensaur.us/mushi-mushi/admin')).toBe('https://mushi.kensaur.us')
  })
})
