/**
 * FILE: packages/mcp/src/__tests__/tool-json.ts
 * PURPOSE: Test helper. Every tool's text result is wrapped in wrap-untrusted's
 *          data delimiters unless the catalog's UNWRAPPED_TOOLS lists it, so a
 *          test that reads a tool's JSON first takes it out of the wrapper.
 *          A text without the wrapper is parsed as it is.
 */

const OPEN = /^<mushi-data role="[^"]*">\n[\s\S]*?\n<content>\n/
const CLOSE = '\n</content>\n</mushi-data>'

/** The JSON a tool returned in its text block, out of the data delimiters when it has them. */
export function toolJson<T = any>(text: string): T {
  const open = text.match(OPEN)
  if (!open) return JSON.parse(text) as T
  const end = text.lastIndexOf(CLOSE)
  if (end < 0) throw new Error('wrapped tool text has no closing </content></mushi-data>')
  return JSON.parse(text.slice(open[0].length, end)) as T
}
