/**
 * Visitor-facing copy shared across docs routes (FAQ, pricing, connect, login).
 * Hero/category strings live in @mushi-mushi/brand and landing-copy.ts.
 */
import { ADMIN_DEMO_BASE } from '../data/admin-screenshots'

export interface PublicFaqItem {
  q: string
  a: string
}

export const PUBLIC_FAQ: readonly PublicFaqItem[] = [
  {
    q: 'I see no report button in my app',
    a: 'On your computer: start the app again, so that it reads .env.local. In Next.js, app/layout.tsx must wrap {children} in <Providers>; the file app/providers.tsx alone shows nothing. npx mushi-mushi doctor tells you when that step is missing. On your live site: add the MUSHI settings from .env.local at your host, then publish again.',
  },
  {
    q: 'Reports return 401 or never show up',
    a: 'Check that your project ID and SDK key match the console. Run mushi ping, then send a test report from the last step on the Set up page. Use the SDK key, not the key your editor uses.',
  },
  {
    q: 'MCP tools list is empty in Cursor',
    a: 'Restart Cursor after editing .cursor/mcp.json. If you signed in through the browser, you need no key: open Cursor\'s MCP settings and sign in to mushi again. Only the local setup (a command with MUSHI_API_KEY) needs a key and MUSHI_PROJECT_ID in env; mint that key on Manage apps.',
  },
  {
    q: 'Widget shows but classification stays pending',
    a: 'On Mushi Mushi Cloud you need no AI key: open Billing and check whether this app has reached its diagnoses for the month. Self-hosters: add your Anthropic or OpenAI key under Settings → AI keys, and confirm migrations are applied and the classify worker is deployed.',
  },
  {
    q: 'The report button never appears in my store build',
    a: 'A phone app takes the Mushi Mushi settings in when it is built. In the console, open Settings → Connect → Native app CI secrets and send the missing ones to GitHub, then build again.',
  },
] as const

export const PUBLIC_FAQ_MCP: readonly PublicFaqItem[] = [
  ...PUBLIC_FAQ,
  {
    q: 'Cursor says it cannot reach the Mushi Mushi server',
    a: 'Run npx mushi-mushi setup --ide cursor again to rewrite the config, then restart Cursor and sign in when the browser opens. If you use the local setup with a key instead, check on Manage apps that the key is still active.',
  },
  {
    q: 'Claude Code says "HTTP 404 dialing" the Mushi Mushi server',
    a: 'Your editor saved an old sign-in for the server and keeps reusing it. Clear it: in Claude Code run /mcp, pick mushi, and choose to clear authentication (or remove the server and add it again). Then sign in once more.',
  },
] as const

/** Plain-English definition — no model names (those belong in depth sections). */
export const DIAGNOSIS_PLAIN =
  'A diagnosis is one completed plain-English root cause — the moment Mushi Mushi finishes reading a report and can hand your editor a paste-ready fix prompt. Noise filtered out or duplicate reports collapsed to one row do not count. You pay for comprehension, not volume.'

/**
 * Primary /pricing CTA — rendered under the lede and again at the foot
 * (<PricingCta />). `?src=pricing` is what the console reads as the signup
 * source; <MushiSiteAnalytics /> adds `ref=` from the first-touch utm_source
 * at click time.
 */
export const PRICING_CTA = {
  label: 'Sign up free — 3 apps, 300 diagnoses/mo, no card',
  href: `${ADMIN_DEMO_BASE}/signup?src=pricing`,
  note: 'Move to Builder for 1,000 diagnoses a month. Upgrade from Billing, no sales call.',
} as const

export interface PricingTierCta {
  label: string
  href: string
  /** Absolute URL to another app / site, or a `mailto:` — rendered as a plain `<a>`. */
  external: boolean
}

/**
 * "Get started" column of <PricingTiersTable />, keyed by PRICING_TIERS id.
 * Paid tiers deliberately start on Free — there is no checkout before a
 * project exists; Billing upgrades from inside the console.
 */
export const PRICING_TIER_CTAS: Readonly<Record<string, PricingTierCta>> = {
  'self-host': { label: 'Read the guide', href: '/self-hosting', external: false },
  free: { label: 'Sign up free', href: `${ADMIN_DEMO_BASE}/signup?src=pricing-free`, external: true },
  indie: {
    label: 'Sign up free, upgrade later',
    href: `${ADMIN_DEMO_BASE}/signup?src=pricing-indie`,
    external: true,
  },
  pro: {
    label: 'Sign up free, upgrade later',
    href: `${ADMIN_DEMO_BASE}/signup?src=pricing-pro`,
    external: true,
  },
  // docs/adr/0015 — kensaurus@gmail.com is the product inbox. Enterprise is
  // sales-led (owner decision 2026-10-10): no self-serve checkout.
  enterprise: {
    label: 'From $499/mo — contact us',
    href: 'mailto:kensaurus@gmail.com?subject=Mushi%20Mushi%20Enterprise%20inquiry',
    external: true,
  },
}

export const CLOUD_INTRO = {
  lead: 'Mushi Mushi Cloud at kensaur.us/mushi-mushi is the hosted version. It runs the same code as the public repo, including the source-available enterprise folder. We run it; you pay by the number of apps, with one diagnosis allowance shared by your whole team.',
  diagnosisNote:
    'A diagnosis = one finished plain-English root cause written to your queue. Filtered noise and deduplicated groups do not count.',
  meteredWhy:
    'A plan sets how many apps your team can have; diagnoses are the allowance under it. Free covers three apps and 300 diagnoses a month, Builder three apps and 1,000, Studio ten apps and 3,000. Bug signals are bursty, so past the allowance each diagnosis is a few cents, with a monthly overage cap you set for the team. Duplicate reports collapse, so you pay once per root cause.',
} as const

export const CONNECT_SKILLS = {
  intro:
    'Skills are written instructions your editor reads when it needs them, for example how to sort bugs or check security.',
  whatAreSkillsTitle: 'What are skills?',
  whatAreSkillsBody:
    'They are SKILL.md files in GitHub repos. Mushi Mushi keeps a copy and suggests the right one when a report comes in. Your agent reads them. Nothing runs by itself.',
  learnMoreHref: 'https://kensaur.us/mushi-mushi/docs/sdks/skills',
  learnMoreLabel: 'Learn about skills →',
  /**
   * The skills `npx skills add kensaurus/mushi-mushi` installs, in the order
   * the Connect lane lists them. scripts/sync-skills.mjs --check fails when
   * this list and the repo's skills/ folder disagree.
   */
  skillNames: [
    'mushi-mushi',
    'mushi-setup',
    'mushi-triage',
    'mushi-debug',
    'mushi-test',
    'mushi-sdk-upgrade',
    'mushi-check-live-app',
  ],
} as const

/**
 * The row under the Connect picker. Names, taglines and links come from the
 * pinned family slice (@mushi-mushi/marketing-ui), so only these words live here.
 */
export const CONNECT_MORE = {
  title: 'More for your AI agent, from the maker of Mushi Mushi',
  body: 'Two separate tools, free and open source. Mushi Mushi works without them.',
  appIds: ['kenji-skills', 'lazycow-studio'],
} as const

export const QUICKSTART_HUB_LEDE =
  'Five steps: add the button, report something, read why it broke, let your AI fix it, then put the button on your live site.'

export const QUICKSTART_ONE_KEY_CALLOUT =
  'The wizard makes two keys (passwords your tools use to talk to Mushi Mushi): an SDK key that can only send reports, which goes in your app, and a CLI key that can also read them, which stays on your computer and also works for the MCP tools in your editor.'

export const CONCEPTS_INDEX_LEDE =
  'A user runs into something broken. Mushi Mushi records it, tells you in plain English what went wrong, and gives your editor instructions for the fix.'

export const ADMIN_INDEX_LEDE =
  'The console is the website where your bug reports arrive. This is what to look at each day, and what to leave alone.'

export const INCIDENT_LOOP_LEDE =
  'A user hit a bug in your live app, and you want your AI to fix it. The bug arrives in your Mushi Mushi list with the likely cause, and you paste its fix prompt into Cursor. If you build with AI, start here.'

export const MCP_QUICKSTART_LEDE =
  'Ask your editor what broke. Mushi Mushi answers there, with the report, the likely cause and how to fix it. The connection uses MCP, the standard way AI editors connect to outside tools.'

export const CURSOR_INTEGRATION_LEDE =
  'Your AI wrote the code. When something breaks on your live app, Cursor can read the report itself. You get the cause in plain English first, then the change.'

export interface PricingTierRow {
  id: string
  name: string
  /** Apps a team can watch: the plan's headline limit (docs/plan-pricing.md, 2026-10-28). */
  apps: string
  monthly: string
  annual?: string
  cloudCost?: string
  diagnoses: string
  retention?: string
  seats?: string
  /** Plain-English feature summary — no "AI triage" jargon. */
  highlights: string
  /** Shorter notes column on /cloud */
  cloudNotes?: string
  /** One plain sentence for the plan cards at the top of /pricing (self-serve plans only). */
  plain?: string
}

/**
 * Shown under every price on the docs site (paid-trust 2026-12-17). The Stripe prices are
 * tax-exclusive with automatic tax, so tax is added at checkout where it applies.
 */
export const PRICING_TAX_NOTE = 'Prices are in US dollars, plus tax where it applies.'

/** Single source of truth for plan rows on /pricing and /cloud. */
export const PRICING_TIERS: readonly PricingTierRow[] = [
  {
    id: 'self-host',
    name: 'Self-host',
    apps: 'Unlimited',
    monthly: 'Free forever',
    diagnoses: 'Unlimited (your own AI key)',
    retention: 'Your choice',
    seats: 'Unlimited',
    highlights: 'Full OSS stack — MIT SDK, AGPLv3 server, bring your own LLM keys',
  },
  {
    id: 'free',
    name: 'Free',
    apps: '3',
    monthly: '$0',
    cloudCost: '$0 / mo',
    diagnoses: '300 / mo',
    retention: '30 days',
    seats: '1',
    highlights: 'Three apps and the whole loop: plain-English diagnosis and a fix packet in your editor, plugins and usage alerts; agent fix PRs once you connect GitHub. Hard stop at the limit, no limit with your own AI key',
    // No AI or Cursor key is needed: diagnoses run on Mushi Mushi's key when the
    // app has none (_shared/byok.ts resolves the platform key last). Your own
    // key is optional (pricing_plans.feature_flags.byok is true on Free).
    // Caveat: classify-report is on the debited list in
    // _shared/hosted-llm-billing.README.md, so with MUSHI_HOSTED_LLM_BILLING=on
    // an empty wallet could refuse a platform-key diagnosis. Keep this claim in
    // step with that flag.
    cloudNotes:
      'All SDKs, the hosted console, plugins and usage alerts. No AI key needed; with your own Anthropic or OpenAI key there is no diagnosis cap. Community support in GitHub Discussions',
    plain: 'Up to 3 apps. Up to 300 bugs explained a month. No card, no AI key.',
  },
  {
    id: 'indie',
    name: 'Builder',
    apps: '3',
    monthly: '$29 / mo',
    annual: '$290 / yr ($24.17/mo)',
    cloudCost: '$29 / mo',
    diagnoses: '1,000 / mo',
    retention: '90 days',
    seats: '1',
    highlights:
      '1,000 diagnoses, 90 days of history and email support; then $0.03/diagnosis with a $50 overage cap you set',
    cloudNotes:
      'Three apps, 1,000 diagnoses, email support; $0.03 per extra diagnosis',
    plain: 'Up to 3 apps. 1,000 bugs explained a month, shared by every app in your team. Adds 90 days of history and email support.',
  },
  {
    id: 'pro',
    name: 'Studio',
    apps: '10',
    monthly: '$79 / mo',
    annual: '$790 / yr ($65.83/mo)',
    cloudCost: '$79 / mo',
    diagnoses: '3,000 / mo',
    retention: '180 days',
    seats: '5',
    highlights:
      'A portfolio of apps: 5 seats, the weekly report across your apps, longer history; then $0.03/diagnosis up to a $200 cap',
    // Integrations (Sentry, Linear, Jira, Slack, GitHub) are on every plan:
    // api/routes/integrations.ts has no plan gate. Studio's own flags are
    // teams, shared_views and intelligence_reports (the weekly report).
    // Your own AI key is on every plan (pricing_plans.feature_flags.byok,
    // migration 20261028180000), so no row lists it as a plan feature.
    // A subscription belongs to the team (billing_subscriptions.organization_id;
    // _shared/org-billing.ts resolves every plan limit per organization and
    // _shared/quota.ts counts diagnoses across the team's apps), so the plan's
    // diagnoses, app limit, seats, retention and plugins are all the team's.
    cloudNotes:
      'Ten apps, 5 seats, weekly report, shared views; $0.03 per extra diagnosis',
    plain: 'Up to 10 apps and 5 people on your team. 3,000 bugs explained a month, shared by every app, with a weekly report.',
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    apps: 'Unlimited',
    monthly: 'From $499 / mo',
    annual: 'Custom',
    cloudCost: 'From $499 / mo',
    diagnoses: 'Custom',
    retention: 'Up to 365 days',
    seats: 'Unlimited',
    // SAML SSO is built (console → SSO) but switched on per team on request. SOC 2 is evidence
    // collection toward it (nightly snapshots of five controls, see
    // /security/soc2), not a certification. Only the Tokyo cluster is live
    // (see /security/data-residency); no regional cluster or SLA is promised
    // here. SCIM is omitted: Mushi does not offer it (ADR 0093).
    highlights: 'SAML SSO on request, SOC 2 evidence collection (not a certification), priority support',
    cloudNotes:
      'SAML SSO on request, SOC 2 evidence collection, 365-day retention, managed in your own cloud account',
  },
] as const
