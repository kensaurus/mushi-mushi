/**
 * FILE: packages/server/supabase/functions/_shared/mcp-tool-counts.ts
 * PURPOSE: How many MCP tools an editor gets, for the console's Editor agents
 *          page and the hosted-server probe. The catalog itself
 *          (packages/mcp/src/catalog.ts) is too big to import into `api`
 *          (its upload budget), so the numbers live here and
 *          packages/mcp/src/__tests__/mcp-tool-counts-parity.test.ts checks
 *          them against the real catalog and the `core` preset on every run.
 *
 * REGRESSION (live walk 2026-12-01): the page said "147 tools available"
 * while a new editor gets the `core` preset (12 tools) and the probe
 * expected all 147 from a server that lists 12 by default.
 *
 * Pure: no imports, no env.
 */

export const MCP_TOOL_COUNTS = {
  /** Every tool in the catalog (TOOL_CATALOG + TDD_TOOL_CATALOG + CODEBASE_TOOL_CATALOG). */
  total: 154,
  /** The `core` preset (PRESET_TOOLS.core): what an editor gets when it names no tool set. */
  onByDefault: 12,
  /** The `core` tools a read-only key sees (the connection probe mints one). */
  onByDefaultReadOnly: 9,
  resources: 8,
  prompts: 6,
} as const

/** Tools an editor can turn on when it asks (find_tools, enable_toolset, or MUSHI_FEATURES=all). */
export const MCP_TOOLS_ON_REQUEST = MCP_TOOL_COUNTS.total - MCP_TOOL_COUNTS.onByDefault
