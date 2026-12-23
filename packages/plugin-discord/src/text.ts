// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi

/** Control characters, and characters that turn the reading direction. */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g

/**
 * Report and fix text for a Discord message: one line of plain text, at most
 * `max` characters, that mentions nobody and names no link. Mirrors
 * `discordText` in the server's `_shared/chat-text.ts`.
 */
export function discordText(value: string | null | undefined, max: number): string {
  const text = (value ?? 'unknown')
    .replace(/\s+/g, ' ')
    .replace(HIDDEN, '')
    .trim()
    .replace(/\](?=\()/g, '] ')
    .replace(/@(?=everyone\b|here\b)/gi, '@\u200B')
    .replace(/<@(?=[!&]?\d)/g, '<@\u200B')
  if (text.length <= max) return text
  let out = ''
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break
    out += ch
  }
  return `${out}\u2026`
}
