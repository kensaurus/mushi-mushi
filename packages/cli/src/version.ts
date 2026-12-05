// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/cli/src/version.ts
 * PURPOSE: Single source of truth for the CLI version at runtime.
 *
 * The bundler (tsup) replaces `__MUSHI_CLI_VERSION__` with the literal from
 * `package.json` at build time. Falling back to `'0.0.0-dev'` keeps
 * `tsc --noEmit` happy during development.
 */

declare const __MUSHI_CLI_VERSION__: string | undefined

export const MUSHI_CLI_VERSION: string =
  typeof __MUSHI_CLI_VERSION__ === 'string' ? __MUSHI_CLI_VERSION__ : '0.0.0-dev'

/**
 * npm spec for the MCP server written into persistent IDE configs (mcp.json,
 * Zed settings): a caret range on the current minor (`^0.33` = 0.33.x), so
 * patch fixes arrive without a config edit. Never `@latest` (supply-chain and
 * cold-start costs on every editor launch); `mushi upgrade` / re-running
 * setup moves the range to a new minor. Synced to packages/mcp/package.json by
 * `scripts/sync-mcp-pin.mjs` — never hand-edit the version.
 */
export const MUSHI_MCP_PIN_SPEC = '@mushi-mushi/mcp@^0.35'
