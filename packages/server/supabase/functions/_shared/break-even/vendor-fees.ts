/**
 * FILE: packages/server/supabase/functions/_shared/break-even/vendor-fees.ts
 * PURPOSE: The list prices and benchmarks the break-even model uses (ADR 0098),
 *          each with the official page it was read from and the read date.
 *          Public list prices only: no account's own figures belong here.
 *
 * When a price changes, update `value`, `quote` and `readDate` together, and
 * the docs page (apps/docs/content/break-even.mdx) that lists them.
 */

export interface ListPrice {
  value: number
  unit: string
  url: string
  /** The words on the page the value was read from. */
  quote: string
  /** YYYY-MM-DD the page was read. */
  readDate: string
}

const READ = '2026-12-02'

function p(value: number, unit: string, url: string, quote: string): ListPrice {
  return { value, unit, url, quote, readDate: READ }
}

const APPLE_SBP = 'https://developer.apple.com/app-store/small-business-program/'
const APPLE_PROGRAM = 'https://developer.apple.com/programs/whats-included/'
const PLAY_FEES = 'https://support.google.com/googleplay/android-developer/answer/112622?hl=en'
const PLAY_SIGNUP = 'https://support.google.com/googleplay/android-developer/answer/6112435?hl=en'
const STRIPE_JP = 'https://stripe.com/jp/pricing'
const RC_PRICING = 'https://www.revenuecat.com/pricing/'
const RC_REPORT = 'https://www.revenuecat.com/state-of-subscription-apps/'
const SUPABASE = 'https://supabase.com/pricing'
const SENTRY = 'https://sentry.io/pricing/'
const GH_ACTIONS = 'https://docs.github.com/en/billing/reference/actions-runner-pricing'

export const PRICES = {
  // Store and payment fees, as a fraction of the gross price.
  appleSmallBusinessCommission: p(0.15, 'fraction of gross', APPLE_SBP, 'It features a reduced commission rate of 15% on paid apps and Apple In-App Purchases'),
  appleDeveloperProgramPerYear: p(99, 'USD per membership year', APPLE_PROGRAM, 'The Apple Developer Program is 99 USD per membership year'),
  playSubscriptionServiceFee: p(0.1, 'fraction of gross', PLAY_FEES, 'Auto-renewing subscriptions (new & existing installs) [...] 10% + 5% billing fee'),
  playBillingFee: p(0.05, 'fraction of gross', PLAY_FEES, 'Billing fee applies when a user completes a purchase of an in-app digital service or feature using Google Play Billing'),
  playRegistrationOnce: p(25, 'USD one time', PLAY_SIGNUP, 'There is a US$25 one-time registration fee.'),
  stripeJpCard: p(0.036, 'fraction of gross', STRIPE_JP, '3.6% カードでの決済成功ごと'),
  stripeJpCurrencyConversion: p(0.02, 'fraction of gross, added', STRIPE_JP, '+ 2% 通貨換算 が必要な場合 (when currency conversion is required)'),
  revenuecatFreeMtr: p(2500, 'USD tracked revenue per month', RC_PRICING, 'Pay nothing for up to $2,500 in monthly tracked revenue.'),
  revenuecatFee: p(0.01, 'fraction of all tracked revenue once the threshold is reached', RC_PRICING, "Once you reach $2.5K MTR, you'll be charged 1%."),
  // Infrastructure list prices.
  supabaseProPlan: p(25, 'USD per organization per month', SUPABASE, 'Pro [...] From $25 / month [...] First project included.'),
  supabaseMicroCompute: p(10, 'USD per project per month', SUPABASE, '| Micro | $10 | Shared compute | 1 GB |'),
  supabaseComputeCredit: p(10, 'USD per organization per month', SUPABASE, 'Paid plans include $10/mo in compute credits, enough to cover one Micro instance.'),
  sentryTeamPlan: p(26, 'USD per month, billed annually', SENTRY, 'Team [...] $26/mo When billed annually with default pre-paid data'),
  githubLinuxMinute: p(0.006, 'USD per Linux minute', GH_ACTIONS, '| Linux 2-core (x64) | actions_linux | $0.006 |'),
} as const satisfies Record<string, ListPrice>

/** App categories the RevenueCat benchmark reports a day-35 download-to-paid median for. */
export const BENCHMARK_CATEGORIES = [
  'overall',
  'business',
  'education',
  'gaming',
  'health_fitness',
  'media_entertainment',
  'photo_video',
  'productivity',
  'shopping',
  'social_lifestyle',
  'travel',
  'utilities',
] as const
export type BenchmarkCategory = (typeof BENCHMARK_CATEGORIES)[number]

/**
 * Median day-35 download-to-paid conversion, RevenueCat "State of
 * Subscription Apps" 2026. Business, Health & Fitness, Gaming and overall are
 * quoted from the page text; the others are the medians of the page's
 * category chart, rounded to one decimal.
 */
export const D35_BENCHMARK: Record<BenchmarkCategory, ListPrice> = {
  overall: p(0.02, 'fraction of downloads', RC_REPORT, 'Globally, median lands at 2.0%.'),
  business: p(0.026, 'fraction of downloads', RC_REPORT, 'Business median: 2.6% (top quartile above 5.0%).'),
  health_fitness: p(0.029, 'fraction of downloads', RC_REPORT, 'Health & Fitness median: 2.9% (top quartile above 6.2%).'),
  gaming: p(0.01, 'fraction of downloads', RC_REPORT, 'Gaming median: 1.0% (lowest; top quartile above 2.3%).'),
  education: p(0.022, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Education: median 2.15'),
  media_entertainment: p(0.015, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Media & Entertainment: median 1.49'),
  photo_video: p(0.021, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Photo & Video: median 2.1'),
  productivity: p(0.019, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Productivity: median 1.93'),
  shopping: p(0.013, 'fraction of downloads', RC_REPORT, 'Shopping median: 1.3%.'),
  social_lifestyle: p(0.02, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Social & Lifestyle: median 2'),
  travel: p(0.022, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Travel: median 2.19'),
  utilities: p(0.019, 'fraction of downloads', RC_REPORT, 'Day 35 download-to-paid by category, Utilities: median 1.87'),
}

const FED_H10 = 'https://www.federalreserve.gov/releases/h10/current/'

/**
 * The price an app is assumed to sell at while no connector reads one and no
 * one has entered one: the median monthly price across all categories, labelled
 * "assumed" wherever it is used.
 */
export const ASSUMED_MONTHLY_PRICE: ListPrice = p(8, 'USD a month', RC_REPORT, 'Monthly: Most common at $10, median risen from $7 to $8')

/** Currencies a price may be entered in besides USD, with the rate it is converted at. */
export const FX_PER_USD = {
  JPY: { ...p(159.52, 'JPY per USD', FED_H10, 'JAPAN | YEN | [...] Nov. 27 | 159.5200 (H.10, released November 30, 2026)'), rateDate: '2026-11-27' },
} as const satisfies Record<string, ListPrice & { rateDate: string }>
export type ForeignCurrency = keyof typeof FX_PER_USD

export function isBenchmarkCategory(v: unknown): v is BenchmarkCategory {
  return typeof v === 'string' && (BENCHMARK_CATEGORIES as readonly string[]).includes(v)
}
