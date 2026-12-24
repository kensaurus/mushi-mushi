/**
 * FILE: packages/server/supabase/functions/_shared/risk-words.ts
 * PURPOSE: The sensitive areas a fix touches that its file names do not show (owner, 2026-12-17: money
 *          and tax rules, and who may see or change whose data, always wait for a person). A path says
 *          "src/services/reminder.service.ts"; the bug says "a missing row on the statutory tax return".
 *
 *            saidAreas    what the report and its diagnosis say
 *            changedAreas what the changed lines of the diff say (tests, docs and comments left out),
 *                         and whether they reach outside the app: a new outside address, script,
 *                         frame, socket or package (owner's audit, 2026-12-17)
 *
 *          quality-gate.ts changeRisk adds both to the path rules, so every gate reads one answer.
 *
 *          Measured on 711 real fixes of ten apps (2026-12-17): the report's words made 36 more of them
 *          high risk, 21 in the one app that does tax, and none in five others; the diff's words added
 *          none beyond paths and report. Keep the words narrow: "account", "role" or "limit" alone are
 *          in half of all reports.
 *
 * Pure and import-free.
 */

const TAX = 'tax and accounting'
const PAYMENTS = 'payments'
const PERMISSIONS = 'permissions'

/** Japanese has no word breaks, so these match anywhere in the text. */
const TAX_JA = /税|給与|源泉|年末調整|法定調書|減価償却|仕訳|決算|帳簿|会計|社会保険|年金|還付|納付/
const PAYMENTS_JA = /請求書|返金|課金/
const PERMISSIONS_JA = /他人の|他社の|別のアカウント|権限/

const SAID: ReadonlyArray<readonly [string, RegExp, RegExp]> = [
  [
    TAX,
    // "accounting for", as in "not accounting for the keyboard", is no accounting.
    /\b(?:tax(?:es|able|ation)?|vat|payroll|pay ?slips?|withholding|depreciation|accounting(?! for)|bookkeeping|fiscal year|e-?tax|eltax)\b|\b(?:annual|yearly|statutory) (?:rate|limit|threshold|cap)s?\b/i,
    TAX_JA,
  ],
  [PAYMENTS, /\b(?:refunds?|invoic(?:es?|ing)|payouts?|double[- ]charg\w*|overcharg\w*)\b/i, PAYMENTS_JA],
  [
    PERMISSIONS,
    // Whose data: "another customer's document", "other accounts' background jobs", one sentence at most.
    /\b(?:another|other|different|wrong) (?:\w+ )?(?:accounts?|customers?|users?|tenants?|members?|organi[sz]ations?|compan(?:y|ies)|workspaces?|person|people)(?:'s|s'|’s|s’|')?\s[^.\n]{0,80}\b(?:data|records?|files?|documents?|jobs?|lists?|books|folders?|sessions?|photos?|rows?)\b|\bownership\b|\baccount scop\w+|\bcross[- ](?:account|tenant|user|customer)\b|\btenants?\b|\brow[- ]level security\b|\bRLS\b|\bread-only (?:team )?(?:member|user|role)s?\b|\bviewers? can\b|\bunauthori[sz]ed\b|\baccess control\b|\bIDOR\b|\bprivileges?\b|\bx-account-id\b/i,
    PERMISSIONS_JA,
  ],
]

/** The sensitive areas a text is about, in this file's order. */
export function saidAreas(text: string | null | undefined): string[] {
  if (!text) return []
  return SAID.filter(([, en, ja]) => en.test(text) || ja.test(text)).map(([area]) => area)
}

const CHANGED: ReadonlyArray<readonly [string, RegExp]> = [
  [
    TAX,
    /\b(?:vat|payroll|pay_?slip|withholding|depreciation|e-?tax|eltax)\b|\b(?:tax|payroll|withholding|depreciation)[A-Z_]\w*|\w(?:Tax|Payroll|Withholding|Depreciation)(?![a-z])|税率|税額|[法消所住市県][人費得民]税|源泉|年末調整|法定調書|減価償却|延滞税|給与(?:所得|支払)/,
  ],
  [
    PERMISSIONS,
    // A query scoped to an owner, an owner comparison, or a role or ownership check that changed.
    /\b(?:eq|match|where|filter)\(\s*\{?\s*['"]?(?:user_id|userId|owner_id|ownerId|account_id|accountId|tenant_id|tenantId|organization_id|organizationId)\b|\b(?:user_id|owner_id|account_id|tenant_id|userId|ownerId|accountId|tenantId)\s*[!=]==?|\b(?:assert|verify|check|require|ensure)(?:Owner|Ownership|Access|Member|Role|Permission|Admin|Tenant)\w*\(|\brole\s*[!=]==?\s*['"](?:owner|admin|viewer|member|editor)/,
  ],
]

/** What a fix touches when it adds a way out of the app that its file names never show. */
export const OUTSIDE = 'outside addresses, scripts or packages'

/** Addresses a test, a sample or this machine uses: never a new way out. */
const HARMLESS_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(?:[\w-]+\.)*(?:example\.(?:com|org|net)|test|invalid|localhost))$/i
const URL_HOST = /\b(?:https?|wss?):\/\/([\w.-]+|\[[\d:a-f]+\])/gi
/**
 * Added code that loads or embeds something from outside, whatever its address: a script or frame
 * tag, a socket, an event stream, a Content-Security-Policy source list, a module from a URL or a
 * package registry (Deno's npm:, jsr:), a worker from a URL.
 */
const OUTSIDE_CODE = /<script\b|<iframe\b|<frame\b|<embed\b|<object\b|\bnew\s+(?:WebSocket|EventSource|Worker|SharedWorker)\s*\(|\b(?:connect|script|frame|child|img|default|worker)-src\b|\bfrom\s+['"](?:npm|jsr|https?):|\bimport\s*\(\s*['"](?:npm|jsr|https?):|\bimportScripts\s*\(|\bsrcdoc\s*=/i

/** A test, fixture or mock by its name, also where the repo's own test rule (quality-gate-risk.ts isTestPath) does not see one: `x.unit.ts`, `fixtures/`. */
const TEST_NAME = /(?:^|[/._-])(?:tests?|specs?|unit|e2e|fixtures?|mocks?|__mocks__|stories)(?:[/._-]|$)/i

/**
 * Does this file's diff add a way out of the app? A new outside host (one no unchanged or removed line
 * of the same file already names), or added code that loads or embeds something from outside. Docs,
 * data files and comments never count; the caller leaves tests out.
 */
export function addsOutsideReach(file: { filename: string; patch?: string | null }): boolean {
  if (!file.patch || NO_LOGIC.test(file.filename) || TEST_NAME.test(file.filename)) return false
  const known = new Set<string>()
  const added: string[] = []
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    const code = line.slice(1).trim()
    if (!code || COMMENT.test(code)) continue
    if (line.startsWith('+')) added.push(code)
    else for (const m of code.matchAll(URL_HOST)) known.add(m[1]!.toLowerCase())
  }
  for (const code of added) {
    if (OUTSIDE_CODE.test(code)) return true
    for (const m of code.matchAll(URL_HOST)) {
      const host = m[1]!.toLowerCase()
      if (!known.has(host) && !HARMLESS_HOST.test(host)) return true
    }
  }
  return false
}

/** Files whose words say nothing about what the app does: docs, data and lists. */
const NO_LOGIC = /\.(md|mdx|txt|json|ya?ml|csv|svg|snap)$/i
const COMMENT = /^(?:\/\/|\/?\*|#|--|<!--)/

/** The sensitive areas one file's changed lines touch: added and removed code, no comments. */
export function changedAreas(file: { filename: string; patch?: string | null }): string[] {
  if (!file.patch || NO_LOGIC.test(file.filename)) return []
  const out = new Set<string>()
  for (const line of file.patch.split('\n')) {
    if (!/^[+-](?![+-]{2})/.test(line)) continue
    const code = line.slice(1).trim()
    if (!code || COMMENT.test(code)) continue
    for (const [area, re] of CHANGED) if (re.test(code)) out.add(area)
  }
  if (addsOutsideReach(file)) out.add(OUTSIDE)
  return [...out]
}
