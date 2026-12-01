/**
 * FILE: apps/admin/src/lib/keyLabel.ts
 * PURPOSE: The name an app key gets when "Make a key" makes it: "set-up, 1 Dec"
 *          in the console's date format (re-check 2026-12-01, R16: every key
 *          was named "default", so a list of keys could not tell them apart).
 *          Editor (MCP) keys keep the server's "mcp-readonly" / "mcp-readwrite".
 */

import { consoleDate } from './format'

export function newKeyLabel(now: Date = new Date()): string {
  return `set-up, ${consoleDate(now, { now })}`
}
