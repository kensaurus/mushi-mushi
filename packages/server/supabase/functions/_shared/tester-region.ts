/**
 * FILE: packages/server/supabase/functions/_shared/tester-region.ts
 * PURPOSE: Where Mushi Mushi Bounties testers may live (legal review L10,
 *          2026-12-07). The tester says which country they live in; no IP
 *          address is looked at. People in the EU and EEA cannot join for now:
 *          Directive (EU) 2024/2831 on platform work covers work done there.
 *          Asked when someone becomes a tester, joins an app or sends a report.
 *          Someone who was already a tester before the rule started keeps full
 *          access for 30 days after it, the notice period Terms section 16
 *          promises (the lead, 2026-12-07). New testers are refused at once.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export const REGION_GRACE_DAYS = 30
const DAY_MS = 86_400_000

/**
 * When the rule took effect: written by migration 20261212600400 the moment it runs at deploy, the
 * day existing testers are emailed. Null when it cannot be read: then nobody gets the grace.
 */
export async function regionRuleFrom(db: SupabaseClient): Promise<string | null> {
  const { data, error } = await db.from('mushi_runtime_config').select('value').eq('key', 'tester_region_rule_from').maybeSingle()
  const value = (data as { value?: unknown } | null)?.value
  return !error && typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null
}

/** EU and EEA members, and the EU territories that have their own code. EL is the EU's own code for Greece. */
const EU_EEA = new Set(
  ('AT BE BG HR CY CZ DK EE FI FR DE GR EL HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO ' +
    'AX GF GP MF MQ RE YT').split(' '),
)
/** Two letters that name no single country. */
const NOT_A_COUNTRY = new Set(['EU', 'XX', 'ZZ'])

export type TesterRegion =
  | { ok: true; country: string }
  | { ok: false; status: 400 | 403; code: 'country_required' | 'region_not_supported'; message: string }

/**
 * `testerSince`: when they became a tester; `ruleFrom`: regionRuleFrom(). Leave them out for someone
 * joining now (enroll): the rule applies to them at once. A tester from before `ruleFrom` who lives in
 * the EU or EEA passes for REGION_GRACE_DAYS after it; a missing country is asked for either way.
 */
export function checkTesterCountry(raw: unknown, opts: { testerSince?: string | null; ruleFrom?: string | null; now?: Date } = {}): TesterRegion {
  const country = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (!/^[A-Z]{2}$/.test(country) || NOT_A_COUNTRY.has(country)) {
    return { ok: false, status: 400, code: 'country_required', message: 'Choose the country you live in.' }
  }
  if (EU_EEA.has(country)) {
    const since = opts.testerSince ? Date.parse(opts.testerSince) : NaN
    const from = opts.ruleFrom ? Date.parse(opts.ruleFrom) : NaN
    const now = (opts.now ?? new Date()).getTime()
    if (since < from && now < from + REGION_GRACE_DAYS * DAY_MS) return { ok: true, country }
    return {
      ok: false,
      status: 403,
      code: 'region_not_supported',
      message: 'Mushi Mushi Bounties is not open to people who live in the EU or EEA for now, because we have not yet worked out how the new EU rules on platform work apply to it.',
    }
  }
  return { ok: true, country }
}
