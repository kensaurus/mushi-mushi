/**
 * Visitor-facing copy for the docs landing page.
 * SSOT for section prose — hero/category strings re-export from @mushi-mushi/brand.
 */
import { MUSHI_CANONICAL_URLS, MUSHI_TAGLINE_V2 } from '@mushi-mushi/brand'
import { ADMIN_DEMO_BASE } from '../data/admin-screenshots'

/** EditorialHero — eyebrow + lead (title stays JSX in index.mdx for <em>). */
export const LANDING_HERO = {
  /**
   * Not the category: the H1 already is the short form of the one sentence
   * (ADR 0075), and an eyebrow that repeats it says nothing.
   */
  eyebrow: 'Open source',
  /**
   * The plain subline under the H1: the brand ladder's shortest line, with
   * "likely", because a diagnosis can be wrong. It was the longer `subHero`
   * until 2027-01-01; what Mushi Mushi reads is told in "How it works".
   */
  lead: MUSHI_TAGLINE_V2.micro.replace('the cause', 'the likely cause'),
  /**
   * The facts row under the hero's check box: what trying it costs. Plain text,
   * no links, so the hero keeps one primary action and one secondary one.
   * No star count: at this stage a small number is anti-proof.
   */
  facts: [
    'Free for three apps: 300 diagnoses a month, no card',
    'No coding needed with Lovable or Bolt',
  ],
} as const

/**
 * The hero's picture: one bug from the tap to what comes back, drawn, not
 * filmed. The shop is made up and `caption` says so on the page.
 * No link and no button in it, so the hero keeps its one action (ADR 0056).
 */
export const LANDING_HERO_STORY = {
  /** What a screen reader hears instead of the picture. */
  summary:
    'A drawing of one bug. In a made-up plant shop, the total says $NaN. Someone taps “Report a bug”. Kenji looks at the bug through a magnifier. What comes back is the likely cause and a fix prompt.',
  caption: 'A made-up shop, as an example.',
  shop: { cart: 'Your cart', first: 'Monstera', second: 'Golden cactus', total: 'Total', checkout: 'Check out', report: 'Report a bug' },
  received: 'Received',
  said: '“The total says $NaN”',
  /** What a person gets back, in general words: an example cause written by us would be an invented answer. */
  backLabel: 'What you get back',
  back: 'The likely cause, in plain English.',
  backMore: 'And a fix prompt for your AI.',
} as const

/**
 * The sample diagnosis anyone can read without signing up or installing,
 * linked one scroll down in "How it works". It says "sample" because it is one.
 */
export const LANDING_SAMPLE_LINK = {
  id: 'landing-sample',
  label: 'See a sample diagnosis',
  href: '/demo/diagnosis',
} as const

/** The hero's action while the free check is off: LANDING_INSTALL_LEAD on the button, this under it. */
export const LANDING_HERO_SETUP = {
  id: 'landing-hero-setup',
  note: 'For Lovable, Bolt, Cursor, Claude Code and more.',
} as const

/**
 * The hero's action while the free check is on (ADR 0056): value before trust.
 * A URL box that starts the free Production Check in place (no sign-up, nothing
 * to install) and opens its report on /check. `src` is the funnel id the check records.
 */
export const LANDING_CHECK = {
  id: 'landing-check',
  src: 'landing-hero',
  heading: 'Check your live app free',
  inputLabel: 'Your live app’s address',
  placeholder: 'your-app.com',
  button: 'Check my app',
  note: 'No sign-up, nothing to install. About 30 seconds.',
  emptyError: 'Enter your app’s address, like your-app.com.',
  offError: 'The free check is paused right now. You can add the report button to your app instead: the steps are further down this page.',
} as const

/**
 * What a visitor typed in the hero box, as an http(s) address `/check` accepts
 * (`urlFromSearch` needs a scheme): `my-app.com` becomes `https://my-app.com`.
 * Null when nothing usable was typed.
 */
export function normalizeCheckUrl(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`
  try {
    const u = new URL(withScheme)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null
    return withScheme
  } catch {
    return null
  }
}

/** The lead over the hero's SECOND action, the install box (ADR 0056). */
export const LANDING_INSTALL_LEAD = 'Add the report button to your app'

/**
 * The actions inside the hero's install box, one per tab, so no two share an
 * intent. `id` becomes `cta_click.cta_id` (and `?src=` on the signup link);
 * `landing-hero` stays on signup so the funnel keeps its history — it is the
 * Lovable/Bolt tab's first step, the one path that needs the console first.
 * The Cursor deeplink is built in the component from the shared MCP client
 * registry (`buildOAuthInstall`), the same way /connect builds it.
 */
export const LANDING_HERO_START = {
  console: {
    id: 'landing-hero',
    label: 'Sign up free to get your line',
    href: `${ADMIN_DEMO_BASE}/signup?src=landing-hero`,
  },
  cursor: {
    id: 'landing-hero-cursor',
    label: 'Add to Cursor',
  },
  npx: {
    id: 'landing-hero-npx',
    label: 'Add the report button to your app',
    cmd: 'npx mushi-mushi',
  },
  more: {
    // Was the hero's secondary button; the editor picker for every client.
    id: 'landing-connect',
    label: 'Other editors',
    href: '/connect',
  },
} as const

/**
 * The prompt a newcomer pastes into their AI editor after connecting it. The
 * AI runs the wizard itself: `--yes` takes the defaults, which an agent's
 * shell needs (no prompts to answer), and the sign-in opens in the person's
 * browser. That run sends its own test report, so the prompt asks for no second one.
 * /quickstart and /sdks/launcher carry the same request, with a dry run first.
 */
export const LANDING_SETUP_PROMPT =
  'Add Mushi Mushi to this app. In the project folder run `npx mushi-mushi --yes`. It prints a sign-in link: show it to me and wait while I approve it in my browser. If it prints code, add that code to the file it names and make sure the app uses it. In Next.js, wrap {children} in app/layout.tsx with the new <Providers>. Then run `npx mushi-mushi doctor` and tell me which files you changed and what doctor says.'

/** What to ask once a real user reports a bug. */
export const LANDING_FIX_PROMPT = 'Get the latest Mushi Mushi report and fix it.'

/**
 * The hero's install box, its second action since ADR 0056 (owner, 2026-10-27:
 * "how to install with Claude or Cursor, and give the user a simple prompt").
 * Pick what you build with, Lovable or Bolt first, then the same
 * three steps for each: the cycle of ADR 0027 (connect, bugs come in, a fix
 * you review), each step ending in what you should see. Every editor install
 * is URL-only (`buildOAuthInstall`), so the editor runs the Mushi sign-in on
 * first use and the page needs no key.
 */
export const LANDING_INSTALL = {
  label: 'Install with',
  tabs: [
    // Lovable/Bolt first (ADR 0056): a no-code founder is the same buyer.
    { id: 'lovable', label: 'Lovable or Bolt', connect: 'Sign up, name your app and choose Lovable or Bolt. Then copy the message you get. Your line is in it.' },
    { id: 'claude-code', label: 'Claude Code', connect: 'Run this in your terminal. It adds Mushi Mushi to Claude Code. After step 2, run claude mcp login mushi to sign in.' },
    { id: 'cursor', label: 'Cursor', connect: 'Click to add Mushi Mushi to Cursor, then open a chat. Your browser asks you to sign in later: do step 2 first.' },
    { id: 'other', label: 'Other editors', connect: 'Pick yours: VS Code, Windsurf, Zed, Claude Desktop and more. Your browser asks you to sign in later: do step 2 first.' },
  ],
  steps: {
    connect: 'Connect your editor',
    setup: 'Paste this prompt',
    fix: 'Fix a real bug',
  },
  setupCheck: 'A report button in your app, once you start it again. Tap it and report something that is really wrong.',
  fixLead: 'When someone reports a bug, ask your AI:',
  fixCheck: 'What went wrong, which files to change and how to check it. You review the change before it goes live.',
  cursorAlt: 'Add Mushi Mushi to Cursor',
  otherLabel: 'Choose your editor',
  otherHref: '/connect',
  /** For someone without an AI editor: the same wizard, by hand. */
  noEditor: 'No AI editor? Run it yourself:',
  /** Where reports are read, and that no mail comes for each one: true in every tab. */
  reports: 'Every report waits in your Mushi Mushi console. There is no mail for each one. Your phone can tell you when a bug needs you, if you turn that on.',
} as const

/**
 * The no-build loader `@mushi-mushi/web` publishes, pinned to major 1. Same URL
 * as quickstart/web.mdx, packages/web/src/loader.ts and the console's
 * LOADER_CDN_URL (docs-meta.test.ts and check:loader-cdn-url hold them equal).
 */
const LANDING_LOADER_URL = 'https://cdn.jsdelivr.net/npm/@mushi-mushi/web@1/dist/mushi.loader.global.js'

/**
 * The Lovable / Bolt tab. Their builders have no terminal, so there is no
 * `npx`: the person signs up, copies the message the console prints with their
 * own line in it (project ID and key filled in), and pastes it into the
 * builder's chat. The SDK key in the line can only send reports
 * (`report:write`), like any browser key.
 *
 * The message asks for "every page", not for index.html: Lovable's new projects
 * (TanStack Start, since May 2026) are not the single page its older ones are.
 *
 * `byHand.line` is an example, and says so, so it has no Copy button: it cannot
 * work. `YOUR_SDK_KEY` is the placeholder the console's own Script tag tab
 * prints until a key is made (apps/admin/src/lib/sdkSnippets.ts).
 */
export const LANDING_INSTALL_LOVABLE = {
  steps: {
    connect: 'Get your line',
    setup: 'Paste it into the Lovable or Bolt chat',
    fix: 'Read what went wrong',
  },
  setupLead: 'Paste the message into the chat and send it. It asks Lovable or Bolt to add your line to every page. Then publish.',
  setupCheck: 'A report button on your published app. Tap it and send yourself a first report.',
  byHand: {
    label: 'I add it to the code myself',
    lead: 'Put your line in the <head> that every page shares. That is index.html or the root layout. This is an example: yours has your own ID and key.',
    line: `<script async src="${LANDING_LOADER_URL}" data-project="YOUR_PROJECT_ID" data-key="YOUR_SDK_KEY"></script>`,
  },
  fixLead: 'Each report says what probably went wrong. It has a prompt to paste back into the chat.',
  connector: { label: 'Or read reports inside Lovable with the Mushi Mushi connector →', href: '/quickstart/lovable-mcp' },
  guide: { label: 'Step-by-step guide →', href: '/quickstart/lovable-bolt' },
} as const

/** Landing FAQ — visible Q&A doubles as FAQPage JSON-LD (answers stay plain text). */
export interface LandingFaqItem {
  q: string
  a: string
  /** Which group the question is listed under. "No coding" comes first. */
  group: LandingFaqGroupId
  /** A link shown under the answer. The JSON-LD answer stays the plain text of `a`. */
  more?: { label: string; href: string }
}

export type LandingFaqGroupId = 'no-code' | 'developers'

/**
 * The questions that left the landing on 2026-12-25 because the page already
 * answers them, word for word as they stood there. They are the page
 * /questions, in both languages; its structured data is built from this list,
 * and lib/questions-page.test.ts holds the page's text to it.
 */
export const QUESTIONS_PAGE: ReadonlyArray<{ q: string; a: string }> = [
  {
    q: 'What is Mushi Mushi, in plain terms?',
    a: 'It is a button in your app that people tap when something goes wrong. Mushi Mushi reads what they wrote and what the app was doing, works out what probably broke, and writes instructions your AI can follow to fix it. You paste those into Lovable or Bolt, or the AI in your code editor reads them itself. The name comes from 虫 (mushi), Japanese for insect. A bug, in other words.',
  },
  {
    q: 'I build in Lovable or Bolt and have no terminal. Can I use it?',
    a: 'Yes. Sign up free and copy the message from your setup page. Paste it into the Lovable or Bolt chat, then publish. Your app now has a report button. When someone uses it, you get a note about what went wrong and a prompt to paste back into Lovable or Bolt.',
  },
  {
    q: 'Who makes it, and can I use it today?',
    a: 'I do. I am Kenji Sakuramoto, one developer in Japan, and my company is Kensaurus 合同会社. I run Mushi Mushi on my own live apps and sites. You can use the hosted version today. The libraries are on npm and the code is on GitHub. The native iOS, Android and Flutter libraries are still previews.',
  },
  {
    q: 'Is Mushi Mushi a Sentry alternative?',
    a: "It can be, or it can run alongside Sentry. Sentry is built around what the code threw, with a User Feedback widget and replay alongside. Mushi Mushi starts from what the user reported, ingests Sentry's errors too, explains each one in plain English, and hands your agent a fix prompt to start from. One queue, with or without Sentry.",
  },
  {
    q: 'Do I need Sentry to use it?',
    a: 'No. If you already have Sentry (a popular service that records errors when code crashes), keep it. Point its alerts at Mushi Mushi and those errors join the same list as the reports from your users. Repeats of one bug become one row. When the fix is merged, the bug is marked resolved in Sentry too.',
  },
] as const

/** The link from the landing's question list to that page. */
export const LANDING_FAQ_MORE = {
  label: 'More questions: what it is in plain terms, no terminal, who makes it, Sentry →',
  href: '/questions',
} as const

/** The FAQ's two groups, in the order they are shown (ADR 0056: the no-code path first). */
export const LANDING_FAQ_GROUPS: readonly { id: LandingFaqGroupId; label: string }[] = [
  { id: 'no-code', label: 'No coding' },
  { id: 'developers', label: 'Developers' },
] as const

export const LANDING_FAQ: readonly LandingFaqItem[] = [
  {
    group: 'no-code',
    q: 'Do I need to know how to code?',
    a: 'No. In Lovable or Bolt you paste one prompt, and you never open a terminal. When someone reports a bug, you read a short note about what went wrong and paste the fix back into Lovable or Bolt. Look at the change before you publish it.',
  },
  {
    group: 'no-code',
    q: 'How long does setup take?',
    a: 'About five minutes. In Lovable or Bolt you sign up, copy one line and ask the builder to add it. In Cursor or Claude Code it is one command. The first answer usually comes about 10 seconds after the first report. Write about something that is really wrong: a made-up test gives Mushi Mushi little to go on.',
  },
  {
    group: 'no-code',
    q: 'What does it collect from my users?',
    a: 'When someone sends a report: what they typed, a picture of the screen if they attach one (they see it first and can remove it; password and card-number boxes are blacked out), the page address, their browser and screen size, and the app\'s recent error messages. It also counts page visits with a random ID, and skips browsers that ask not to be tracked. No name or email is collected unless your app passes one. On the free plan, reports are deleted after 30 days; each app\'s first report stays up to 90.',
    more: { label: 'The full list, and one sentence for your own privacy note →', href: '/quickstart/lovable-bolt#what-it-collects-from-your-users' },
  },
  {
    group: 'no-code',
    q: 'How do I remove it?',
    a: 'Ask Lovable or Bolt: "Remove the Mushi Mushi script tag from every page", then publish. The report button is gone and nothing more is sent. To delete what was already collected, delete the project on the Manage apps page of your Mushi Mushi console.',
    more: { label: 'How to remove it, step by step →', href: '/quickstart/lovable-bolt#how-to-remove-it' },
  },
  {
    group: 'no-code',
    q: 'Do I need my own AI key?',
    a: 'No. Mushi Mushi uses its own AI to work out what went wrong. The fix is written by the AI you already use, such as Cursor, Claude Code or Lovable. If you do add a key of your own, the free plan has no monthly limit.',
  },
  {
    group: 'developers',
    q: 'Do I need Sentry, or does this replace it?',
    a: 'You don\'t need Sentry, and you don\'t have to drop it. Sentry is built around what the code threw, with a User Feedback widget and replay alongside. Mushi Mushi starts from what the user reported. If you already have Sentry, keep it and point its alerts at Mushi Mushi: those errors join the same list, and repeats of one bug become one row. When the fix is merged, the bug is marked resolved in Sentry too.',
  },
  {
    group: 'developers',
    q: 'What does npx mushi-mushi do?',
    a: 'It runs a setup wizard on your computer. The wizard finds out which framework your app uses (React, Next.js, Vue, Nuxt, Svelte, Angular, React Native, Expo, Capacitor or Node) and installs the right library. It saves your settings in your env file, and warns you if that file is not in .gitignore. It asks before it adds anything to your code. It never commits or pushes. You can read its source on GitHub first.',
  },
  {
    group: 'developers',
    q: 'How do I debug an app that Cursor or Claude Code wrote?',
    a: 'Connect your editor to Mushi Mushi with the install box near the top of this page. It is one command for Claude Code and one click for Cursor. After that, your AI can read each bug report itself, with the likely cause and how to fix it, and you stay in the editor. The connection uses MCP, the standard way AI editors connect to outside tools.',
  },
  {
    group: 'developers',
    q: 'Is it open source? Can I self-host?',
    a: 'Yes. The libraries you add to your app (SDKs) are MIT and the server is AGPLv3. One command runs the whole thing on your own server.',
  },
  {
    group: 'developers',
    q: 'Can an AI agent write the fix for me?',
    a: 'Yes, if you want that. Connect your GitHub repo and turn on automatic fixes, and an agent opens a pull request for a diagnosed bug. The built-in agent needs no key of your own. To use Cursor agents, add your Cursor key, or run them on your own computer with mushi work. If you add your own Anthropic key, a second AI reads the pull request next to the original report and says merge, fix first, or do not merge. It is there to catch a fix that only hides the problem. Nothing is merged unless you merge it or turn on automatic merging.',
  },
  {
    group: 'developers',
    q: 'Which frameworks are supported?',
    a: 'On the web: React, Vue, Svelte and Angular, and any other site through the browser widget. On phones: React Native and Capacitor. On the server: Node. The same wizard installs all of them. The native iOS, Android and Flutter SDKs are previews, and you install those from the GitHub repo.',
  },
] as const

export const LANDING_MEDIA_INTRO =
  'The report button on a real app (glot.it), and the Fixes page of the Mushi Mushi console. Click a picture to open the live page.'

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

export const LANDING_WHAT_THIS_IS = {
  /**
   * One plain "Mushi Mushi is …" sentence, the shape answer engines lift as a
   * definition. Short form and promise come from the brand SSOT so it cannot
   * drift from the H1, the npm cards or the JSON-LD.
   */
  definition: `Mushi Mushi is the open-source ${MUSHI_TAGLINE_V2.short.replace(/^The /, '')}: ${lowerFirst(MUSHI_TAGLINE_V2.promise)}.`,
} as const

export const LANDING_WHERE_TO_START_INTRO =
  'Something else brought you here? Pick the one that sounds like you.'

export interface LandingPathCard {
  title: string
  desc: string
  href: string
  cmd?: string
  /** When set, the card is a tracked CTA (`cta_click.cta_id`). */
  ctaId?: string
}

/**
 * Situations, not products: a newcomer knows what happened to them, not our
 * words. Each card leads to the one page for it. /use-cases lists the same ones.
 */
export const LANDING_WHERE_TO_START: readonly LandingPathCard[] = [
  {
    title: 'A user says it is broken',
    desc: 'It happened today and you need to find the cause. A checklist, in order.',
    href: '/use-cases/lovable-app-broke-in-production',
  },
  {
    title: 'I use Lovable or Bolt and have no terminal',
    desc: 'Paste one message into the chat. Your app gets the report button.',
    href: '/quickstart/lovable-bolt',
  },
  {
    title: 'I want my users told when it is fixed',
    desc: 'What the person who reported it hears, and how you know the fix works.',
    href: '/quickstart/live-to-confirmed',
  },
  {
    title: 'I already use Sentry',
    desc: 'Keep it. Its errors join the same list, each with a cause in plain English.',
    href: '/plugins/sentry',
  },
  {
    title: 'I maintain several apps',
    desc: 'One page for all of them, with the app that needs you first.',
    href: '/admin/portfolio',
  },
  {
    title: 'I want to look around the console first',
    desc: 'Sign up free, name an app and open a sample bug. Nothing to install.',
    // Absolute URL (not `/admin/onboarding`) so the apex-redirect CloudFront
    // Function — which treats `/admin/*` as a docs-nested prefix — never gets
    // a chance to send this to the *documentation* page instead of the app.
    href: `${ADMIN_DEMO_BASE}/onboarding?src=landing-console`,
    ctaId: 'landing-console',
  },
] as const

export const LANDING_QUICKSTART_INTRO =
  'Guides for one tool or one kind of app:'

export interface LandingPlatformCard {
  title: string
  icon: string
  /**
   * Real product logo, served from `public/brand/platforms/<slug>.svg`.
   * Every card previously rendered the same generic Mushi mark, so four
   * visually identical tiles claimed to be four different platforms — the
   * tell that a page is mocked up rather than shipped.
   *
   * Bundled rather than fetched from a CDN: the docs CSP is
   * `img-src 'self' data: blob: https://*.supabase.co`, so any third-party
   * image host is blocked outright and would silently fall back to the very
   * state this replaces. Local assets also keep visitor IPs off a third
   * party on a public marketing page. Marks are CC0 (Simple Icons), used
   * nominatively to identify the platform each quickstart supports.
   */
  iconSlug?: string
  /** Brand hex (with `#`) — the mark is masked to keep its own identity. */
  iconColor?: string
  href: string
  cmd: string
  desc: string
  badge?: string
}

/**
 * Shared brand mark path (served from apps/docs/public).
 * Prefix with MUSHI_BASE_PATH so static export under
 * `/mushi-mushi/docs` does not emit root-absolute `/brand/*`
 * (those 404 on the kensaur Default origin; CF 301 is only a safety net).
 */
const DOCS_BASE = (process.env.NEXT_PUBLIC_MUSHI_BASE_PATH ?? '').replace(/\/+$/, '')
const LANDING_BRAND_MARK = `${DOCS_BASE}/brand/logo-mark.svg`

/** Base path for assets under `apps/docs/public`. Exported so components can
 *  build self-hosted asset URLs without re-deriving the static-export prefix. */
export const MUSHI_DOCS_BASE = DOCS_BASE

export const LANDING_QUICKSTART_PLATFORMS: readonly LandingPlatformCard[] = [
  {
    title: 'From a report to a fix',
    icon: LANDING_BRAND_MARK,
    href: '/quickstart/incident-loop',
    cmd: 'Get the latest Mushi Mushi report and fix it.',
    desc: 'A bug in your live app → a plain-English read → a fix prompt ready to paste into Cursor.',
    badge: 'Cursor or Claude Code',
  },
  {
    title: 'MCP server',
    icon: LANDING_BRAND_MARK,
    iconSlug: 'anthropic',
    iconColor: '#D97757',
    href: '/quickstart/mcp',
    cmd: 'npx mushi-mushi setup --ide cursor',
    desc: 'Ask your editor what broke and get a fix brief, in Claude, Cursor or Codex. No extra AI key needed.',
    badge: 'Editor-first',
  },
  {
    title: 'Next.js and React',
    icon: LANDING_BRAND_MARK,
    iconSlug: 'react',
    iconColor: '#61DAFB',
    href: '/quickstart/react',
    cmd: 'npx mushi-mushi',
    desc: 'The wizard installs the SDK, saves your settings and can send a test report.',
  },
  {
    title: 'Mobile',
    icon: LANDING_BRAND_MARK,
    iconSlug: 'flutter',
    iconColor: '#02569B',
    href: '/quickstart/mobile',
    cmd: 'npx mushi-mushi',
    desc: 'React Native and Capacitor: shake the phone to report, and reports wait until the phone is back online. iOS, Android and Flutter SDKs are previews.',
    badge: 'Mobile',
  },
] as const

export interface LandingComparisonRow {
  label: string
  foil: string
  mushi: string
}

export const LANDING_COMPARISON_ROWS: readonly LandingComparisonRow[] = [
  {
    label: 'What it sees',
    foil: 'Errors and performance, plus Session Replay and a User Feedback widget',
    mushi: 'User reports from the widget with a screenshot, plus the errors Sentry catches, in one queue',
  },
  {
    label: 'What lands in your queue',
    foil: 'A stack trace (the technical record of where the code failed)',
    mushi: 'A short user note plus the screenshot they were looking at',
  },
  {
    label: 'Repeat bugs',
    foil: 'Repeat events of the same error group into one issue',
    mushi: 'Repeat user reports of the same broken button collapse to one row, even when nothing threw',
  },
  {
    label: 'What you learn from fixes',
    foil: 'A resolved issue reopens as a regression if it recurs; there is no lessons file for your editor',
    mushi: 'Past fixes become rules your editor sees on the next PR (.mushi/lessons.json)',
  },
  {
    label: 'Closing the loop',
    foil: 'Resolve by hand, from a commit that references the issue, or in a release. On paid plans Seer can draft the fix PR',
    mushi: 'A draft PR from your agent; merging it resolves the linked Linear issue, and the linked Sentry issue once you add a Sentry token (every plan)',
  },
  {
    label: 'Reporter attribution',
    foil: 'The user you set with setUser, or the name and email on a feedback submission; no credit when it is fixed',
    mushi: '"Fixed by Kenji" in the changelog and an SDK toast, once Releases is enabled',
  },
  {
    label: 'From your IDE',
    foil: 'Sentry\'s MCP server lets Cursor or Claude Code read issues and ask Seer',
    mushi: 'Cursor reads the report and the relevant lessons, then proposes the code change',
  },
  {
    label: 'Where it runs',
    foil: 'Their cloud, or yours with getsentry/self-hosted (no Seer)',
    mushi: 'Yours, ours, or both',
  },
] as const

export interface LandingPillar {
  step: string
  name: string
  role: string
  /**
   * Which glyph `<Pillars>` draws above the step. The four cards previously
   * carried no graphic at all, so the loop's most important explanation was
   * four indistinguishable text blocks. Keyed rather than inlined so the copy
   * module stays free of markup.
   */
  glyph: 'install' | 'report' | 'diagnose' | 'group' | 'ship'
}

/** The landing's "How it works": the one job in three steps (ADR 0052). */
export const LANDING_PILLARS: readonly LandingPillar[] = [
  {
    step: 'Step 1',
    name: 'A user reports it',
    glyph: 'report',
    role: 'They tap the report button and write one line. Mushi Mushi adds a picture of the screen, the page and what they tapped.',
  },
  {
    step: 'Step 2',
    name: 'Mushi Mushi explains it',
    glyph: 'diagnose',
    role: 'The likely cause in plain English, the file it points to and how sure it is. Repeat reports of one bug become one item.',
  },
  {
    step: 'Step 3',
    name: 'Your AI fixes it',
    glyph: 'ship',
    role: 'Paste the fix prompt into Cursor, Claude Code or Lovable, or let your editor pull it. You review the change.',
  },
] as const

/**
 * One real bug, told as it went (ADR 0164): glot.it, one of Kenji's own apps.
 * From the report's record and the three pull requests, read 2026-12-25:
 * reported 11 Oct 2026 by our journey test (its browser calls itself
 * MushiJourneyAudit/1.0); two fixes on 20 Oct, 537+6 and 144+3 lines, both held
 * by the review with failing tests and closed; the third started 28 Oct, was
 * done 3 min 10 s later and has 23+1 lines; merged 29 Oct. `verified_at` is
 * empty, so the page says that nobody has confirmed it. The quote is the
 * report's own text, cut where an ellipsis stands. Change a word only with the record open.
 */
export const LANDING_STORY = {
  heading: 'One real bug, wrong turns included',
  lead: 'It comes from glot.it, my own app for learning Thai.',
  quote: '“… the ‘Continue to Listening’ button is hidden under the bottom tab bar even when I scroll all the way down. …”',
  quoteBy: 'The report. My own test wrote it: it clicks through the app like a new user.',
  before: 'Before',
  after: 'After',
  screensSummary:
    'Two drawings of the same phone screen. Before: the button “Continue to Listening” is hidden behind the tab bar. After: it stands above the tab bar.',
  screensCaption: 'The screen before, and what the fix does, drawn in simple lines.',
  days: [
    { day: 'Day 1', name: 'The way on is gone', text: 'The report comes in. On a phone, the lesson stops there. Mushi Mushi rates it “high”.' },
    { day: 'Day 10', name: 'Two fixes, both stopped', text: 'An AI finds the cause: two rules set the space under the button, and the wrong one wins. It writes a fix, then another. A second AI reads both and stops them, because their tests fail.' },
    { day: 'Day 18', name: 'A smaller fix', text: 'The third try takes about three minutes. One rule goes, and a test keeps it out.' },
    { day: 'Day 19', name: 'It goes in', text: 'The second AI says yes this time.' },
  ],
  fixesLabel: 'The three fixes, by size',
  fixes: [
    { label: 'First', lines: 543, what: '543 lines, stopped', went: false },
    { label: 'Second', lines: 147, what: '147 lines, stopped', went: false },
    { label: 'Third', lines: 24, what: '24 lines, went in', went: true },
  ],
  end: 'So it took almost 19 days, and most of that was waiting. Nobody has pressed “it works now” on this one yet.',
} as const

/**
 * The landing's "How it works" since ADR 0056: four steps, each with what you
 * do and what Mushi Mushi does. Same wording as /what-is-mushi-mushi, kept to
 * one card per step so it reads on a phone. `role` is what Mushi Mushi does.
 */
export interface LandingHowStep extends LandingPillar {
  /** What the person does at this step, in plain words. */
  you: string
}

export const LANDING_HOW_STEPS: readonly LandingHowStep[] = [
  {
    step: 'Step 1',
    name: 'Add the button',
    glyph: 'install',
    you: 'Copy one line from Mushi Mushi and ask Lovable or Bolt to add it. In Cursor or Claude Code, it’s one command. About 5 minutes.',
    role: 'Gives you the line with your app’s details already filled in.',
  },
  {
    step: 'Step 2',
    name: 'A customer reports a problem',
    glyph: 'report',
    you: 'Nothing.',
    role: 'Your customer taps the button and types one sentence. Mushi Mushi adds a picture of their screen, the page they were on and what they tapped.',
  },
  {
    step: 'Step 3',
    name: 'Read what went wrong',
    glyph: 'diagnose',
    you: 'Open the report. It’s a short note in plain English.',
    role: 'Works out what probably broke, how serious it is and what that is based on. If ten people report one bug, you see it once.',
  },
  {
    step: 'Step 4',
    name: 'Let your AI fix it',
    glyph: 'ship',
    you: 'Copy the fix instructions into Lovable, Bolt, Cursor or Claude Code. Check the change, then publish.',
    role: 'Writes the fix instructions for your AI builder. When you mark the bug fixed, it can let the customer know.',
  },
] as const

export const LANDING_HOW_IT_WORKS = {
  heading: 'How it works',
  youLabel: 'You:',
  mushiLabel: 'Mushi Mushi:',
  stayInCharge: 'Nothing changes in your app until you say yes.',
  sampleLead: 'One bug from start to finish: what the user wrote, what came with it, the cause and the fix.',
} as const

/**
 * The words around the landing's diagnosis card (SampleDiagnosisCard). The
 * report and the diagnosis themselves come from data/sample-report.json, the
 * file behind /demo/diagnosis.
 */
export const LANDING_DIAGNOSIS = {
  /** First on the card, above the report: on a phone a note under it is a screen away. */
  provenance: 'This is a sample: we wrote the report and the diagnosis.',
  /** The Japanese page adds the cause in Japanese; a diagnosis itself is English. */
  translation: '',
  fix: 'To fix it, paste the text Mushi Mushi writes into Lovable, Bolt, Cursor or Claude Code.',
  copyLabel: 'Copy the sample text',
  readLabel: 'Read the text',
  caution: 'A real diagnosis can be wrong. Look at the change before you publish.',
  technicalLabel: 'Show the technical part',
  evidence: 'the user’s words and a screenshot',
  nextLabel: 'See the whole sample →',
  labels: {
    report: 'A sample report',
    diagnosis: 'What you get back',
    translation: '',
    severity: 'Severity',
    evidence: 'Based on',
    cause: 'Why it broke',
    fix: 'Suggested change',
  },
} as const

/**
 * One real classifier output, shown on /demo/diagnosis under the sample.
 *
 * Source: `reports.stage2_analysis` of report 4618a607 in the public demo
 * project `mushi-demo`, classified 2026-09-20. The report text is a fixture
 * WE wrote (`_shared/demo-report-fixtures.json`, seeded by
 * scripts/marketing/seed-demo.mjs); the diagnosis is the model's output,
 * trimmed only where an ellipsis marks it. Kept as static copy because the
 * demo can be reseeded. Never edit the wording to read better — re-pull it.
 */
export const LANDING_REAL_DIAGNOSIS = {
  report:
    "After finishing the daily lesson the celebration sheet shows '+0 XP earned today' but my streak counter on the home screen incremented by 1. … Also the haptic 'tada' on the celebration sheet that used to fire is silent now. …",
  title: 'Celebration screen shows +0 XP and haptic feedback is silent after lesson',
  severity: 'high',
  category: 'bug',
  // ADR 0133: the evidence step, never the model's own number. The fixture has words only (no
  // screenshot, console or network entries), so it is one kind of evidence.
  evidence: 'One sign',
  evidenceFrom: 'the user’s words',
  rootCause:
    '… The XP value passed to the CelebrationSheet is read from state or props before the XP award async operation resolves, resulting in a stale 0 value being displayed … The haptic \'tada\' feedback call is either gated on the XP value being non-zero, is invoked before the component is fully mounted, or … missing/unreachable on this code path entirely.',
  suggestedFix:
    "… Ensure the XP earned value is sourced from the resolved result of the lesson-completion API call … Guard against rendering '0' as a fallback when the value is undefined/null — use a loading indicator instead. … Verify the haptic 'tada' trigger is called unconditionally on sheet presentation … and is not gated behind the XP value being truthy.",
  editorCmd: 'get_fix_context',
  provenance:
    'The report is a sample we wrote to look like a real one. The diagnosis is what Mushi Mushi’s AI answered on 2026-09-20, shortened where you see an ellipsis (numbering and headings too). It can be wrong, so check it before you merge.',
  nextHref: '/quickstart/incident-loop',
  nextLabel: 'Pull a diagnosis into Cursor or Claude Code →',
  labels: {
    report: 'The report',
    diagnosis: 'Mushi Mushi’s diagnosis',
    classification: 'Classification',
    severity: 'severity',
    category: 'category',
    evidence: 'evidence',
    cause: 'Likely cause',
    fix: 'Suggested fix',
    editor: 'In your editor',
  },
  editorLead: 'Your AI assistant asks Mushi Mushi for the report (the',
  editorRest:
    'tool) and gets one prompt with this diagnosis, the steps to make the bug happen again, the suggested fix and the code involved. You don’t need your own AI key for this.',
} as const

export interface LandingMediatorLink {
  label: string
  detail: string
  href: string
}

/**
 * The mediator map (docs/VISION.md §1.5, Bucket C): where bugs come in and where
 * fixes and status go out. Every row links to the page that documents it —
 * a row with no docs page does not belong here. No counts: they drift.
 */
export const LANDING_MEDIATOR = {
  inbound: [
    { label: 'Your users', detail: 'Widget or shake-to-report, with a screenshot and the console tail', href: '/quickstart/react' },
    { label: 'Sentry', detail: 'An issue-alert webhook drops errors into the same queue', href: '/plugins/sentry' },
    { label: 'Datadog · Bugsnag · Crashlytics · more', detail: 'Alerts from other monitoring tools, turned into reports', href: '/sdks/adapters' },
    { label: 'Your voice', detail: 'Dictate a bug from an iOS Shortcut, Slack, or a Telegram bot', href: '/integrations/voice-intake' },
  ],
  outbound: [
    { label: 'Your editor', detail: 'Cursor or Claude Code reads the diagnosis and fix prompt over MCP', href: '/quickstart/mcp' },
    { label: 'Cloud coding agents', detail: 'A Cursor agent in the cloud drafts the fix and opens a pull request', href: '/plugins/cursor-cloud' },
    { label: 'Linear · Jira · GitHub Issues', detail: 'An issue is filed when a report is classified', href: '/plugins/linear' },
    { label: 'Slack · Discord · Teams', detail: 'Slack gets a card with buttons to dispatch a fix or resolve', href: '/plugins/slack' },
  ],
  core: 'One list: duplicates merged, each bug explained in plain English, past fixes remembered as lessons',
  gating:
    'The SDK, the report button, the diagnosis and the editor connection (MCP server) all work on the free plan. Plugins for other tools need the Builder plan or above on Mushi Cloud, or your own server.',
} as const satisfies {
  inbound: readonly LandingMediatorLink[]
  outbound: readonly LandingMediatorLink[]
  core: string
  gating: string
}

/** Landing pricing strip — tier rows come from PRICING_TIERS (lib/public-copy.ts). */
export const LANDING_PRICING_STRIP = {
  heading: 'What it costs',
  lead: 'A plan is the number of apps Mushi Mushi watches for you, with a number of diagnoses a month. Past that number, Free and annual plans wait. A monthly paid plan charges $0.03 for each extra diagnosis, up to a spending cap: $50 on Builder and $200 on Studio, unless you change it.',
  /** Behind a tap: what the one meter counts, and what the free plan does at its end. */
  countLabel: 'What counts as a diagnosis, and what happens after 300?',
  count: 'One diagnosis is one bug that Mushi Mushi explains. Repeats and noise do not count. After 300 on Free, new reports are kept and wait. They say so, and you pay nothing. Their diagnoses start by themselves when the count begins again on the 1st.',
  // The solo builder's tiers only (ADR 0052); self-hosting is one click away on /pricing.
  tierIds: ['free', 'indie', 'pro'] as const,
  /** The mark on the first plan: where a new reader starts. */
  startHere: 'Start here',
  /** Bar labels; the numbers themselves come from PRICING_TIERS. */
  diagnosesLabel: 'Diagnoses a month',
  appsLabel: 'Apps',
  perMonth: '/ mo',
  /** Under the plans: the Stripe prices are tax-exclusive (paid-trust 2026-12-17). */
  priceNote: 'Prices are in US dollars, plus tax where it applies.',
  cta: 'Full pricing and the estimator →',
  href: '/pricing',
  ctaId: 'landing-pricing',
} as const

/**
 * "Built on one promise" (ADR 0131, owner 2026-12-08), drawn as the loop the
 * promise protects. `promise` is the experience promise word for word
 * (content/concepts/experience-promise.mdx); lib/landing-sections.test.ts pins it.
 * Each of the seven promises sits on the station it protects (PROMISE_STATION
 * in components/landing/LandingPromise.tsx).
 */
export const LANDING_PROMISE = {
  heading: 'Built on one promise',
  promise: 'Never take the user’s flow away from their intent. When it happens, make it visible and recoverable.',
  why: 'So a diagnosis starts from what your user was trying to do, and Mushi Mushi says “fixed” to them only once the fix is live.',
  partsLabel: 'The seven parts of the promise, N1 to N7',
  loopLabel: 'The loop the promise protects',
  loop: [
    { step: 'In flow', line: 'Your user is doing what they meant to do.' },
    { step: 'Breakdown', line: 'Something stops them.' },
    { step: 'Visible', line: 'They can see what happened.' },
    { step: 'Repair', line: 'Retry, undo, a guided step or a fix. Then back in flow.' },
  ],
  loopBack: 'Back in flow',
  promisesLabel: 'Promises kept at this step',
  promises: [
    { id: 'N1', name: 'Intent first', line: 'Start from what the person was trying to do.' },
    { id: 'N2', name: 'Keep the time span', line: 'A sign at once, progress when it’s slow, nothing typed is lost.' },
    { id: 'N3', name: 'Tools disappear, seams show, breakage hands control back', line: 'Every error says what happened and the next step.' },
    { id: 'N4', name: 'Displays agree with each other and with reality', line: '“Fixed” only once it’s live for them.' },
    { id: 'N5', name: 'Respect body and habit', line: 'Easy to reach and read. Learned spots don’t move.' },
    { id: 'N6', name: 'Others stay visible and undoable', line: 'Every AI change can be seen, explained and undone.' },
    { id: 'N7', name: 'Join what the user felt with what the system saw', line: 'Their words next to the logs and the code.' },
  ],
  readPromise: 'Read the experience promise →',
  readBroke: 'How an experience broke →',
} as const

/**
 * One bug report, with and without Mushi Mushi, on one clock (replaced the
 * readme-before-after.png raster on the landing, 2026-12-09). The time labels
 * are deliberately loose: they show the order of magnitude, not a promise.
 */
export const LANDING_BEFORE_AFTER = {
  caption: 'One bug report, two ways, on the same clock.',
  axisLabel: 'Time since the report',
  axis: {
    report: 'The report',
    seconds: 'Seconds',
    minutes: 'Minutes',
    hours: 'Hours',
    days: 'Days',
    week: 'A week',
  },
  without: {
    title: 'Without it',
    outcome: 'Days go by, and they leave.',
    steps: {
      broken: '“It’s broken”',
      whichPage: '“Which page?”',
      daysLost: 'Days lost',
      guess: 'Guess a fix',
      leave: 'They leave',
    },
  },
  with: {
    title: 'With Mushi Mushi',
    outcome: 'Fixed, and they hear about it.',
    steps: {
      tap: 'They tap the button',
      evidence: 'Screenshot and logs come with it',
      cause: 'Cause:',
      fix: 'Your AI fixes it',
      tell: 'You tell them it’s fixed',
    },
  },
} as const

/**
 * What it takes, as a flow (replaced the readme-plug-in.png raster,
 * 2026-12-09): where reports come from, the one list, where the fix goes.
 */
export const LANDING_PLUG_IN = {
  label: 'Where bugs come from, and where the fix goes',
  inHeading: 'Bugs come in from',
  outHeading: 'The fix goes to',
  optional: 'optional',
  inputs: [
    { id: 'users', label: 'Your users', detail: 'One tap on the report button' },
    { id: 'sentry', label: 'Sentry', detail: 'Errors Sentry already records' },
    { id: 'slack', label: 'Slack', detail: 'Bugs you send in from Slack' },
  ],
  core: { name: 'Mushi Mushi', line: 'One list, each bug with its cause' },
  outputs: [
    { id: 'editor', label: 'Your AI editor', detail: 'Cursor, Claude Code, Lovable or Bolt' },
    { id: 'pr', label: 'A draft pull request on GitHub', detail: 'You read it before it goes in' },
    { id: 'released', label: 'Released, and the user is told', detail: '“Fixed” once it is live' },
  ],
} as const

/**
 * The small product pictures on the three extra checks (LandingFeatures),
 * keyed by FeatureTour id. Each is an example, and says so.
 */
export const LANDING_FEATURE_MOCKS = {
  example: 'Example',
  // lodash 4.17.15: High per OSV (CVE-2020-8203 among others), checked 2026-12-09.
  vulnerabilities: {
    aria: 'Example: lodash 4.17.15 has a known high-severity vulnerability',
    cols: { pkg: 'Package', version: 'Version', severity: 'Severity' },
    rows: [
      { pkg: 'lodash', version: '4.17.15', severity: 'High', level: 'high' },
    ],
  },
  'site-watch': {
    aria: 'Example: over the last 24 hours the site was up, except one outage at 03:12 at night',
    range: 'Last 24 hours',
    incident: 'Down at 03:12',
    ticks: ['12:00', '18:00', '00:00', '06:00', '12:00'],
  },
  'first-user-test': {
    aria: 'Example: a test user taps around a shop page and writes “Where is checkout?”',
    screen: 'Shop',
    note: '“Where is checkout?”',
  },
} as const

/** Community line under the closing CTA. */
export const LANDING_COMMUNITY = {
  lead: 'Did an AI write most of your app, and do users write to you about bugs? I’d like to hear what you do with those messages today.',
  label: 'GitHub Discussions →',
  href: `${MUSHI_CANONICAL_URLS.repo}/discussions`,
} as const

export const LANDING_OPERATOR = {
  question: 'Try it on your own app',
  soloCta: 'Sign up free →',
  soloHref: `${ADMIN_DEMO_BASE}/signup?src=landing-closing`,
  soloCtaId: 'landing-closing',
} as const

export const LANDING_MEDIA_CAPTIONS = {
  glotit: {
    alt: 'glot.it dogfood — user taps the Mushi Mushi feedback widget, submits a bug report',
    captionStrong: 'Real users',
    captionRest: '· a shake or tap sends a report on glot.it, a Thai-learning app we run',
  },
  fixes: {
    alt: 'The Fixes page: what needs you, the bugs a Mushi Mushi fix shipped for, and one fix with its pull request',
    captionStrong: 'Fixes',
    captionRest: '· every repair in one list, with its pull request',
  },
} as const

export const LANDING_TRUST_LINKS = [
  {
    label: 'License',
    text: 'SDKs MIT · server AGPL',
    href: `${MUSHI_CANONICAL_URLS.repo}/blob/master/LICENSE`,
  },
  {
    label: 'Self-host',
    text: 'One-command stack',
    href: '/self-hosting',
  },
  {
    label: 'Source',
    text: 'kensaurus/mushi-mushi',
    href: MUSHI_CANONICAL_URLS.repo,
  },
  {
    label: 'Proof',
    text: 'Runs on my own live apps · numbers public',
    href: '/proof',
  },
  {
    label: 'Security',
    text: 'Each account sees only its own data',
    href: '/security',
  },
] as const
