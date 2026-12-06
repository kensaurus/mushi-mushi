/**
 * FILE: packages/server/supabase/functions/_shared/api-contract-item.ts
 * PURPOSE: The "API contract" item of Mushi check (release flag
 *          pr_check_api_contract, ADR 0122): did this pull request break the
 *          app's HTTP API for the clients already using it? The answer comes
 *          from the app's own CI: the mcp-ci `spec-drift` step runs
 *          `oasdiff breaking <base spec> <head spec>` and posts its findings
 *          with the commit (gate_runs, gate 'spec_drift'). Mushi reads only
 *          the run for this exact head: a run for an older commit says
 *          nothing about this one.
 *
 *            no API file changed           OK, nothing to check
 *            no spec set up for the app    OK, said so (not compared)
 *            spec set up, no run for head  Not checked, advisory: never stops a merge
 *            breaking changes              Needs you, each one listed
 *            none                          OK
 *
 *          Pure and import-free: pr-check-db.ts reads the run, pr-check.ts
 *          calls apiContractItem.
 */

export interface ApiFinding {
  /** oasdiff's rule id, e.g. "api-path-removed-without-deprecation". */
  rule: string
  message: string
  /** "GET /v1/items" when oasdiff names one. */
  where: string | null
}

/** What Mushi knows about this head's API, as pr-check-db.ts reads it. */
export type ApiContractState =
  /** The app never posted a spec-drift run in the window: nothing to compare against. */
  | { state: 'no_spec' }
  /** It has, but not for this head (CI has not run yet, or the step is skipped on this branch). */
  | { state: 'missing'; why: string }
  | { state: 'result'; breaking: readonly ApiFinding[] }

/** OpenAPI or Swagger specs, and server code under an api, routes, handlers or controllers folder. */
const SPEC_FILE = /(?:^|\/)(?:openapi|swagger)[^/]*\.(?:ya?ml|json)$/i
const API_CODE = /(?:^|\/)(?:api|apis|routes?|handlers?|controllers?|endpoints?)\/(?:.+\/)?[^/]+\.(?:[cm]?[jt]s|py|go|rb|php)$/i
const TEST_PATH = /(?:(?:^|\/)(?:__tests__|__mocks__|tests?|e2e|fixtures)\/|\.(?:test|spec)\.[cm]?[jt]sx?$)/i

/** How far back a spec-drift run still means "this app has a spec check in CI". */
export const SPEC_CHECK_WINDOW_DAYS = 30

export function isApiPath(path: string): boolean {
  return !TEST_PATH.test(path) && (SPEC_FILE.test(path) || API_CODE.test(path))
}

export function apiContractItem(
  files: ReadonlyArray<{ filename: string }>,
  api: ApiContractState,
): { status: 'pass' | 'fail' | 'not_checked' | 'not_needed'; label: string; detail: string; advisory?: boolean; hits?: Array<{ rule: string; file: string; line: number; text: string; message: string }> } {
  const changed = files.map((f) => f.filename).filter(isApiPath)
  if (changed.length === 0) return { status: 'not_needed', label: 'API contract: no API file changed', detail: 'No API route or OpenAPI spec changed.' }
  const what = `${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`
  if (api.state === 'no_spec') {
    return {
      status: 'not_needed',
      label: 'API contract: no API spec set up',
      // The setup tip lives once on the project (Mushi check setup, GET …/pr-checks?setup=1), not on every PR.
      detail: `It changes ${what}. No API spec is set up for this app, so the API was not compared.`,
    }
  }
  if (api.state === 'missing') {
    return { status: 'not_checked', advisory: true, label: 'API contract: not checked for this commit', detail: `It changes ${what}. ${api.why} This does not stop the merge.` }
  }
  if (api.breaking.length > 0) {
    const first = api.breaking[0]!
    return {
      status: 'fail',
      label: `API contract: ${api.breaking.length} breaking ${api.breaking.length === 1 ? 'change' : 'changes'}`,
      detail: `${first.where ? `${first.where}: ` : ''}${first.message}${api.breaking.length > 1 ? ` And ${api.breaking.length - 1} more.` : ''} Clients that use the API today can break. Keep the old shape, or check every client first.`,
      hits: api.breaking.slice(0, 40).map((b) => ({ rule: b.rule, file: b.where ?? 'API', line: 0, text: b.message.slice(0, 160), message: b.message })),
    }
  }
  return { status: 'pass', label: 'API contract: nothing breaking', detail: `It changes ${what}; the spec check found no breaking change for this commit.` }
}
