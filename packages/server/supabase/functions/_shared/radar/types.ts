/**
 * FILE: packages/server/supabase/functions/_shared/radar/types.ts
 * PURPOSE: Shared shapes for the tech-debt radar (Plan 020 §4): detectors
 *          that catch holes that never throw. Types and the rule catalog
 *          only; no I/O.
 *
 * Every detector returns one DetectorResult per run. A detector whose inputs
 * are missing (nothing declared to check) or whose source could not be read
 * returns `unknown` with a reason — never `ok`. Only a check that actually
 * looked and found nothing is `ok`.
 */

export type RadarSeverity = 'info' | 'warn' | 'error'

/** `finding` = the check looked and found a hole; `unknown` = it could not look. */
export type DetectorState = 'ok' | 'finding' | 'unknown' | 'error'

export interface RadarFinding {
  ruleId: RadarRuleId
  severity: RadarSeverity
  /** One plain-English sentence: what is wrong. */
  message: string
  /** Where: a URL, domain, store id, or repo path. */
  target: string | null
  filePath?: string | null
  line?: number | null
  /** How to fix it: a prompt for the editor, a command, or a console step. */
  fix: string
  evidence?: Record<string, unknown>
}

export interface DetectorResult {
  ruleId: RadarRuleId
  state: DetectorState
  /** Why this state, in one line. Always set. */
  reason: string
  findings: RadarFinding[]
}

export const RADAR_RULE_IDS = [
  // Plan 020 Phase 1 — public probes (no credentials).
  'store_name_mismatch',
  'listing_locale_missing',
  'domain_expiring',
  'tls_expiring',
  'security_headers_missing',
  'review_risk_privacy_url',
  // Plan 020 Phase 1 — host-CI / repo scan rules.
  'storage_sql_delete',
  'play_target_sdk_behind',
  'ios_sdk_behind',
  // Plan 020 Phase 2 — read through connectors (ADR 0017).
  'rpc_secret_reachable_by_anon',
  'storage_orphaned_bytes',
  'edge_fn_unauthenticated_paid',
  'pitr_disabled',
  'storage_not_backed_up',
  'key_shared_across_apps',
  // Plan 020 Phase 3 — revenuecat connector.
  'revenuecat_project_split',
  'revenuecat_app_missing',
  'revenuecat_offering_missing',
  // ADR 0025 — "why nobody can pay" (monetization/rules.ts): the RevenueCat
  // hub, the billing catalog and the store product states.
  'monetization_app_outside_hub',
  'monetization_ios_app_missing',
  'monetization_offering_empty',
  'monetization_entitlement_unattached',
  'monetization_product_not_in_offering',
  'monetization_catalog_drift',
  'monetization_store_product_unready',
  'monetization_webhook_unhealthy',
  // Plan 020 Phase 2 — operator detectors (Mushi's own tables, connector
  // probes and snapshots, the recipe manifest, and the host CI's bundle scan).
  'dead_app_live_spend',
  'provider_key_invalid',
  'store_credential_scope_missing',
  'key_unused_90d',
  'key_in_client_bundle',
  'paid_feature_no_kill_switch',
  'provider_limit_unset',
  // ADR 0028 — a Cursor key set to spend down that dispatched nothing.
  'spend_down_idle',
  // ADR 0038 — known holes in dependencies and the runtime (vuln-watch).
  'known_vulnerable_dependency',
  'runtime_end_of_life',
] as const

/**
 * ADR 0136 — post-quantum readiness, one rule per layer (_shared/pq-check/). Kept out of
 * RADAR_RULE_IDS on purpose: they run behind release flag `pq_readiness` and are stored on their
 * own gate (RADAR_PQ_GATE), so the main radar view, its status and the CI push schema never see
 * them. Security › Encryption reads them.
 */
export const PQ_RULE_IDS = [
  'pq_https_kex',
  'pq_cert_p256_ca',
  'pq_jwt_legacy_secret',
  'pq_db_tls',
  'pq_db_ssl_enforcement',
  'pq_runtime',
  'pq_mobile_stack',
  'pq_pinning',
  'pq_own_keys',
] as const
export type PqRuleId = (typeof PQ_RULE_IDS)[number]
export type RadarRuleId = (typeof RADAR_RULE_IDS)[number] | PqRuleId

export type RadarRuleSource = 'public_probe' | 'repo_scan' | 'host_ci' | 'connector' | 'mushi' | 'advisory_feed'

export interface RadarRuleMeta {
  id: RadarRuleId
  title: string
  /** Where the detector reads from. `mushi` = rows Mushi already keeps (heartbeats, keys). */
  source: RadarRuleSource
  /**
   * For rules answered from ONE connector's current snapshot: that kind.
   * connectorRadarResults treats every rule with this set as its own, so the
   * operator detectors (which read several sources) leave it unset.
   */
  connector?: 'supabase' | 'llm_usage' | 'revenuecat'
  /** The bug it prevents — the drift-test line (ADR 0017). */
  prevents: string
}

export const RADAR_RULES: Readonly<Record<RadarRuleId, RadarRuleMeta>> = {
  store_name_mismatch: { id: 'store_name_mismatch', title: 'Store names match', source: 'public_probe', prevents: 'Users search one name and find another, or a review flags the mismatch.' },
  listing_locale_missing: { id: 'listing_locale_missing', title: 'Store listing in every language', source: 'public_probe', prevents: 'Users in a language you support see a listing they cannot read.' },
  domain_expiring: { id: 'domain_expiring', title: 'Domain not about to expire', source: 'public_probe', prevents: 'The whole app goes dark when the domain lapses.' },
  tls_expiring: { id: 'tls_expiring', title: 'HTTPS certificate not about to expire', source: 'public_probe', prevents: 'Browsers and the app refuse to connect when the certificate lapses.' },
  security_headers_missing: { id: 'security_headers_missing', title: 'Security headers set', source: 'public_probe', prevents: 'Clickjacking, content sniffing and downgrade attacks on the site.' },
  review_risk_privacy_url: { id: 'review_risk_privacy_url', title: 'Privacy policy link works', source: 'public_probe', prevents: 'An App Store or Play rejection because the privacy link is broken.' },
  storage_sql_delete: { id: 'storage_sql_delete', title: 'No storage deletes through SQL', source: 'host_ci', prevents: 'Files stay in the bucket and keep billing after their rows are deleted.' },
  play_target_sdk_behind: { id: 'play_target_sdk_behind', title: 'Android target SDK meets Google Play', source: 'repo_scan', prevents: 'Google Play refuses the next update, or hides the app from new users.' },
  ios_sdk_behind: { id: 'ios_sdk_behind', title: 'iOS build meets App Store upload rules', source: 'repo_scan', prevents: 'App Store Connect refuses the next build upload.' },
  rpc_secret_reachable_by_anon: { id: 'rpc_secret_reachable_by_anon', title: 'No secret-reading function open to anyone', source: 'connector', connector: 'supabase', prevents: 'Anyone with your public key calls a function that reads secrets.' },
  storage_orphaned_bytes: { id: 'storage_orphaned_bytes', title: 'No orphaned storage', source: 'connector', connector: 'supabase', prevents: 'You keep paying for files whose rows are gone.' },
  edge_fn_unauthenticated_paid: { id: 'edge_fn_unauthenticated_paid', title: 'Paid edge functions need auth', source: 'connector', connector: 'supabase', prevents: 'Strangers spend your AI and API credits through an open function.' },
  pitr_disabled: { id: 'pitr_disabled', title: 'Point-in-time recovery on', source: 'connector', connector: 'supabase', prevents: 'A bad migration or delete cannot be undone.' },
  storage_not_backed_up: { id: 'storage_not_backed_up', title: 'Storage files backed up', source: 'connector', connector: 'supabase', prevents: 'Database backups do not include Storage files; lost files stay lost.' },
  key_shared_across_apps: { id: 'key_shared_across_apps', title: 'AI spend tied to each app', source: 'connector', connector: 'llm_usage', prevents: 'Spend you cannot tie to an app cannot be capped, and one leaked key hits every app.' },
  revenuecat_project_split: { id: 'revenuecat_project_split', title: 'Shared purchases in one RevenueCat project', source: 'connector', connector: 'revenuecat', prevents: 'A purchase in one app does not unlock the other app it was sold for.' },
  revenuecat_app_missing: { id: 'revenuecat_app_missing', title: 'Store app registered in RevenueCat', source: 'connector', connector: 'revenuecat', prevents: 'Purchases from an unregistered store app are never seen.' },
  revenuecat_offering_missing: { id: 'revenuecat_offering_missing', title: 'A current RevenueCat offering', source: 'connector', connector: 'revenuecat', prevents: 'The paywall has nothing to show.' },
  monetization_app_outside_hub: { id: 'monetization_app_outside_hub', title: 'Selling apps are in the RevenueCat hub', source: 'connector', connector: 'revenuecat', prevents: 'An app sells outside the hub project, so its purchases are unseen and a shared pass never unlocks it.' },
  monetization_ios_app_missing: { id: 'monetization_ios_app_missing', title: 'iOS app registered in RevenueCat', source: 'connector', connector: 'revenuecat', prevents: 'iPhone users pay and nothing unlocks, because RevenueCat never validates iOS purchases.' },
  monetization_offering_empty: { id: 'monetization_offering_empty', title: 'Offerings have products on every platform', source: 'connector', connector: 'revenuecat', prevents: 'The paywall opens with nothing to buy.' },
  monetization_entitlement_unattached: { id: 'monetization_entitlement_unattached', title: 'Every entitlement is granted by a product', source: 'connector', connector: 'revenuecat', prevents: 'Someone pays for access that no purchase grants.' },
  monetization_product_not_in_offering: { id: 'monetization_product_not_in_offering', title: 'Every product is on a paywall', source: 'connector', connector: 'revenuecat', prevents: 'A product you set up in the store can never be bought.' },
  monetization_catalog_drift: { id: 'monetization_catalog_drift', title: 'RevenueCat matches the billing catalog', source: 'connector', connector: 'revenuecat', prevents: 'What you meant to sell and what the paywall sells drift apart.' },
  monetization_store_product_unready: { id: 'monetization_store_product_unready', title: 'Store products can be bought', source: 'connector', connector: 'revenuecat', prevents: 'The paywall offers a product the store will not sell yet.' },
  monetization_webhook_unhealthy: { id: 'monetization_webhook_unhealthy', title: 'Purchases reach your backend', source: 'connector', connector: 'revenuecat', prevents: 'Purchased credits never arrive because no webhook tells your backend.' },
  dead_app_live_spend: { id: 'dead_app_live_spend', title: 'No spend on an app nobody uses', source: 'mushi', prevents: 'An app nobody opens keeps paying for functions, AI calls and keys.' },
  provider_key_invalid: { id: 'provider_key_invalid', title: 'Every connected key still works', source: 'connector', prevents: 'A revoked or rotated key silently stops a feature until a user notices.' },
  store_credential_scope_missing: { id: 'store_credential_scope_missing', title: 'Store keys have the permissions they need', source: 'connector', prevents: 'A store key without a needed permission fails the next read or release.' },
  key_unused_90d: { id: 'key_unused_90d', title: 'No keys left unused for 90 days', source: 'mushi', prevents: 'A key nobody uses can still leak and be abused; it should be revoked.' },
  key_in_client_bundle: { id: 'key_in_client_bundle', title: 'No secret keys in the built app', source: 'host_ci', prevents: 'Anyone who opens the app or site reads the key out of the bundle and spends on it.' },
  paid_feature_no_kill_switch: { id: 'paid_feature_no_kill_switch', title: 'Paid features can be switched off', source: 'repo_scan', prevents: 'A runaway paid feature keeps spending until a new build ships.' },
  provider_limit_unset: { id: 'provider_limit_unset', title: 'AI providers have a spending limit', source: 'connector', prevents: 'A leaked key or a loop spends without a ceiling; Mushi Mushi cannot cap your own provider keys.' },
  known_vulnerable_dependency: { id: 'known_vulnerable_dependency', title: 'No known holes in your dependencies', source: 'advisory_feed', prevents: 'An attacker uses a published hole in a package or runtime version your app ships, before any user reports a bug.' },
  runtime_end_of_life: { id: 'runtime_end_of_life', title: 'Runtime still gets security fixes', source: 'advisory_feed', prevents: 'The next hole in PHP, Node.js, Python or Go is never fixed for the version you run.' },
  spend_down_idle: { id: 'spend_down_idle', title: 'Spend-down is not idle', source: 'mushi', prevents: 'A Cursor key set to spend itself down sits inside its window and dispatches nothing, so the credits expire unused.' },
  // ADR 0136. No `connector` field on any of these: connectorRadarResults would claim them.
  pq_https_kex: { id: 'pq_https_kex', title: 'Visitors get the new key exchange', source: 'public_probe', prevents: 'Traffic recorded today is decrypted later by a quantum computer (harvest now, decrypt later).' },
  pq_cert_p256_ca: { id: 'pq_cert_p256_ca', title: 'Certificate chain Chrome keeps trusting', source: 'public_probe', prevents: 'Chrome stops trusting the site on 15 March 2027 because a CA in its chain uses a P-256 key.' },
  pq_jwt_legacy_secret: { id: 'pq_jwt_legacy_secret', title: 'Sign-ins use signing keys', source: 'public_probe', prevents: 'Sign-in tokens stay tied to one shared secret that cannot be rotated without signing everyone out.' },
  pq_db_tls: { id: 'pq_db_tls', title: 'Database connections check the certificate', source: 'repo_scan', prevents: 'A database connection that skips certificate checks can be intercepted, whatever key exchange it uses.' },
  pq_db_ssl_enforcement: { id: 'pq_db_ssl_enforcement', title: 'Database refuses unencrypted connections', source: 'connector', prevents: 'A client that forgets TLS talks to the database in the clear.' },
  pq_runtime: { id: 'pq_runtime', title: "Server runtime offers the new key exchange", source: 'repo_scan', prevents: "Your server's own outgoing requests keep using the older key exchange." },
  pq_mobile_stack: { id: 'pq_mobile_stack', title: "Mobile app's requests get the new key exchange", source: 'repo_scan', prevents: "The app's own requests keep using the older key exchange until a store update ships." },
  pq_pinning: { id: 'pq_pinning', title: 'No certificate pins that break on a key change', source: 'repo_scan', prevents: 'A pinned app stops connecting when its host replaces the certificate or the CA.' },
  pq_own_keys: { id: 'pq_own_keys', title: 'Keys your code makes itself', source: 'repo_scan', prevents: 'Signing or key-derivation code that has to move to new algorithms before 2035 is found late.' },
}

/**
 * Store and site facts a project declares (manifest `store`, `links`,
 * `deploy`) — the inputs of the public probes.
 */
export interface PublicProbeTarget {
  /** Play title is canonical (owner rule, 2026-10-02); this is the declared brand name. */
  brandName: string | null
  ios: { bundleId: string | null; appleId: string | null } | null
  android: { package: string | null } | null
  /** Locales the listing must exist in, e.g. `en-US`, `ja`. */
  locales: string[]
  /** Apex or host names to check for expiry. */
  domains: string[]
  /** https URLs of live sites to check headers and TLS on. */
  siteUrls: string[]
  privacyUrl: string | null
}

/** Facts read from repo files (or pushed from the host's CI) for the store-policy rules. */
export interface RepoFacts {
  /** From `android/app/build.gradle`, `android/variables.gradle` or `app.json` (Expo). */
  androidTargetSdk: number | null
  androidTargetSdkSource: string | null
  /** Highest Xcode major the iOS build workflow pins (`xcode-version`, `macos-NN` runner image). */
  xcodeMajor: number | null
  xcodeSource: string | null
  /** `IPHONEOS_DEPLOYMENT_TARGET` / Podfile `platform :ios`. */
  iosDeploymentTarget: string | null
  iosDeploymentTargetSource: string | null
  /** Whether the repo builds for each platform at all (an Android-less repo is not "behind"). */
  hasAndroid: boolean
  hasIos: boolean
}
