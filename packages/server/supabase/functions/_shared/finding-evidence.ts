/**
 * FILE: packages/server/supabase/functions/_shared/finding-evidence.ts
 * PURPOSE: How sure a finding is (2026-12-17). "Secret function open to anyone" was the most
 *          alarming red mark on the Apps page, on 5 apps, every day for a week, and it was false:
 *          the rule had matched the word "key" in the functions' text. A finding now says what it
 *          rests on, and only one that was checked may be drawn red.
 *
 *   checked    The thing the finding claims was read: a live probe, a grant, a ledger, a vendor's
 *              answer, a row Mushi Mushi keeps, or the very line of config or code it names.
 *   suspected  The claim was inferred: words in a function's text, or something nobody declared.
 *              It may be fine. Stored as a warning at most, drawn as a quiet "Suspected".
 *
 * Pure. Every rule Mushi Mushi writes is listed here; finding-evidence.test.ts fails for one that
 * is not. A rule that can do both (a secret function whose grants AND vault access were read) sets
 * `evidence.tier` on the finding itself, which wins over the rule's tier.
 */

export type EvidenceTier = 'checked' | 'suspected'

/** Rules whose claim is inferred, with what was not looked at. */
export const SUSPECTED_RULES: Readonly<Record<string, string>> = {
  rpc_secret_reachable_by_anon: "Who may call the function was read; that it returns a secret is a guess from the words in it.",
  edge_fn_unauthenticated_paid: "That it needs no sign-in was read; that nothing in it checks the caller is a guess from its text.",
  storage_sql_delete: 'The SQL is in the repo; whether it still runs was not checked.',
  paid_feature_no_kill_switch: 'mushi.recipe.json names no switch; the app may still have one.',
  provider_limit_unset: "mushi.recipe.json names no limit; the provider's own setting was not read.",
  'orphan-endpoint': 'No call was seen in 30 days; callers without the SDK are not seen.',
  'crawl-unverified': 'The page could not be read signed in.',
  listing_claim_contradicts_code: 'A model compared the listing with the code; nobody checked it by hand.',
  privacy_label_mismatch: "Worked out from the app's packages; what the app really sends was not checked.",
  pq_db_tls: 'Read from the connection code; the live connection was not tested.',
  pq_mobile_stack: "Worked out from the app's packages; its own traffic was not tested.",
  pq_pinning: 'Matched in the code; the built app was not tested.',
  pq_own_keys: 'Matched in the code; whether it runs was not checked.',
}

/** Rules that read the thing they claim. */
export const CHECKED_RULES: readonly string[] = [
  // Live probes of the store, the domain and the site.
  'store_name_mismatch', 'listing_locale_missing', 'domain_expiring', 'tls_expiring', 'security_headers_missing', 'review_risk_privacy_url',
  'pq_https_kex', 'pq_cert_p256_ca', 'pq_jwt_legacy_secret', 'pq_db_ssl_enforcement',
  // Versions and settings read from the build config, against a published rule.
  'play_target_sdk_behind', 'ios_sdk_behind', 'known_vulnerable_dependency', 'runtime_end_of_life', 'pq_runtime',
  // The built app itself. A key in the bundle is the leak, not a sign of one, so it stays red.
  'key_in_client_bundle',
  // Connectors: the vendor's own answer.
  'storage_orphaned_bytes', 'pitr_disabled', 'storage_not_backed_up', 'key_shared_across_apps', 'provider_key_invalid', 'store_credential_scope_missing',
  'revenuecat_project_split', 'revenuecat_app_missing', 'revenuecat_offering_missing',
  'monetization_app_outside_hub', 'monetization_ios_app_missing', 'monetization_offering_empty', 'monetization_entitlement_unattached',
  'monetization_product_not_in_offering', 'monetization_catalog_drift', 'monetization_store_product_unready', 'monetization_webhook_unhealthy',
  // Rows Mushi Mushi keeps.
  'dead_app_live_spend', 'key_unused_90d', 'spend_down_idle', 'byok_key_invalid', 'spend_cap_unset', 'webhook_never_delivered', 'index_branch_mismatch', 'index_stale',
  // Recipe drift: workflow files, deploy probes, env lists and the migration ledger.
  'workflow_unreadable', 'workflow_no_concurrency', 'workflow_no_timeout', 'macos_unconditional', 'artifact_retention_gt_14', 'cron_more_than_daily', 'default_branch_red',
  'probe_failed', 'not_deployed', 'platform_skew', 'env_missing', 'env_undeclared', 'env_example_mismatch', 'migration_unapplied', 'migration_unknown_remote',
  'integration_declared_missing', 'integration_down_24h', 'sentry_project_mismatch', 'budget_exceeded',
  // Inventory, crawl and schema comparisons.
  'status-claim-violation', 'api-contract-mismatch', 'unknown-call', 'crawl-missing-in-app', 'crawl-missing-in-inventory', 'crawl-fetch-failed',
  'schema-drift-table-removed', 'schema-drift-table-added-no-rls', 'schema-drift-table-added', 'schema-drift-table-modified',
  // Across apps.
  'auth_config_divergent', 'auth_redirect_missing', 'billing_account_undeclared', 'billing_account_mismatch', 'stripe_price_missing', 'deep_link_broken',
  'cross_promo_link_broken', 'cross_promo_untracked', 'shared_channel_untagged', 'push_key_shared', 'ci_cost_concentration', 'recipe_incomplete', 'function_grant_divergence',
  'account_single_owner', 'registrar_autorenew_off', 'store_review_stuck', 'rollout_halted', 'rls-disabled',
]

/** Checks whose rule ids come from a linter, oasdiff or the host's CI: they name the line itself. */
const LINE_GATES: readonly string[] = ['code_health', 'design_drift', 'dead_handler', 'mock_leak', 'spec_drift', 'store_review']

const CHECKED = new Set(CHECKED_RULES)

/**
 * A finding's tier: its own `evidence.tier` when the detector set one, else its rule's. A rule
 * nobody classified is suspected, so a new detector can never open with a red alarm by accident.
 */
export function evidenceTier(ruleId: string | null | undefined, opts: { gate?: string | null; own?: unknown } = {}): EvidenceTier {
  if (opts.own === 'checked' || opts.own === 'suspected') return opts.own
  const id = ruleId ?? ''
  if (Object.prototype.hasOwnProperty.call(SUSPECTED_RULES, id)) return 'suspected'
  if (CHECKED.has(id) || (opts.gate != null && LINE_GATES.includes(opts.gate))) return 'checked'
  return 'suspected'
}

/** A suspected finding is a warning at most: it never reads as serious, and never fails a run. */
export function cappedSeverity<S extends string>(severity: S, tier: EvidenceTier): S | 'warn' {
  return tier === 'suspected' && severity === 'error' ? 'warn' : severity
}

/** The finding with its severity capped by its tier; the recorders store this one. */
export function capSuspected<F extends { ruleId: string; severity: 'info' | 'warn' | 'error'; evidence?: Record<string, unknown> }>(f: F): F {
  return { ...f, severity: cappedSeverity(f.severity, evidenceTier(f.ruleId, { own: f.evidence?.tier })) }
}

/** `evidence.tier` inside a stored finding's `suggested_fix`, when the detector wrote one. */
export function storedTier(suggestedFix: unknown): unknown {
  return (suggestedFix as { evidence?: { tier?: unknown } | null } | null | undefined)?.evidence?.tier
}
