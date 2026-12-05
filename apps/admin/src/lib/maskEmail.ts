/**
 * FILE: apps/admin/src/lib/maskEmail.ts
 * PURPOSE: One way to show a Cursor (or any) account address in the console:
 *          `s***@g***.com`, the same shape the server's maskEmail (work-telemetry.ts)
 *          sends. The Workers page masked one spot and printed the full address in
 *          another (2026-12-05); every account line goes through this. An address
 *          already masked passes through unchanged.
 */

const EMAIL = /\b([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9])[A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*\.([A-Za-z]{2,})\b/g

export function maskEmail(text: string): string {
  return text.replace(EMAIL, (_m, a: string, d: string, tld: string) => `${a}***@${d}***.${tld}`)
}
