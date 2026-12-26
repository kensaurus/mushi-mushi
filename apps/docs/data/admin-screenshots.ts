/**
 * Maps each admin docs slug to its showcase asset under /screenshots/.
 * Synced from docs/screenshots/ via scripts/sync-docs-screenshots.mjs.
 */

export interface AdminScreenshotEntry {
  /** Filename inside public/screenshots/ (dark variant for admin — dark-only UI). */
  image: string
  /** Optional light-mode pair for pages that ship both themes. */
  light?: string
  /**
   * Demo clip file stem (no extension) when it isn't `{slug}-demo` — DocVideo
   * loads `{video}.webm` / `.mp4` / `-poster.webp`. `false`: the page has no clip and shows its picture.
   */
  video?: string | false
  alt: string
  caption: string
  /** Console address the clip links to, joined with ADMIN_DEMO_BASE. */
  route: string
}

export const ADMIN_DEMO_BASE = 'https://mushi.kensaur.us'

/** Shared SDK dogfood tour — recorded on glot.it (kensaur.us/glot-it). */
export const GLOTIT_DEMO_URL = 'https://kensaur.us/glot-it'

export const ADMIN_SCREENSHOTS: Record<string, AdminScreenshotEntry> = {
  index: {
    image: 'report-detail-dark.png',
    video: 'tour-console-v2',
    alt: 'Mushi admin console — DiagnosisFixHero plus animated walk through dashboard, reports, fixes, and Connect',
    caption: 'Live admin demo · free signup · 4-stop incident loop tour',
    route: '/dashboard',
  },
  dashboard: {
    image: 'dashboard-dark.png',
    light: 'dashboard-light.png',
    video: 'dashboard-demo',
    alt: 'Home for one app: is it up, what needs you (PRs to decide, reports to look at), the release train, pages with bugs, and who can reach the repo',
    caption: 'Coffee-length check: is it up, what broke overnight, what needs you today',
    route: '/dashboard',
  },
  onboarding: {
    image: 'onboarding-dark.png',
    alt: 'Onboarding wizard with loop storyboard and setup checklist',
    caption: 'See the full path from report to fix before you wire the SDK',
    route: '/onboarding',
  },
  projects: {
    image: 'projects-dark.png',
    alt: 'Manage apps page — per-app cards with key and report counts',
    caption: 'Every app with its keys and reports, and a test report one click away',
    route: '/projects',
  },
  reports: {
    image: 'reports-dark.png',
    video: 'glotit-report-flow',
    alt: 'Reports inbox with severity stripes and fix actions',
    caption: 'User-felt bugs from glot.it land here with screenshot + breadcrumbs',
    route: '/reports',
  },
  graph: {
    image: 'graph-dark.png',
    light: 'graph-light.png',
    video: false,
    alt: 'Same bug, many reports: the groups with something open on the left, and beside them one group with its state, the places it names and its reports',
    caption: 'Reports that read alike, together, with what is still open',
    route: '/graph',
  },
  lessons: {
    image: 'graph-dark.png',
    alt: 'Rules for your agent: rules learned from bugs that kept coming back, each with how often it was seen and where it came from',
    caption: 'The same bug three times? It becomes a rule your editor reads before the next fix',
    route: '/lessons',
  },
  inventory: {
    image: 'inventory-dark.png',
    light: 'inventory-light.png',
    alt: 'What people can do — verified / unwired / regressed action counts',
    caption: 'Positive-side contract — gates fail when drafts diverge',
    route: '/inventory',
  },
  'anti-gaming': {
    image: 'anti-gaming-dark.png',
    alt: 'Spam — flagged devices and velocity rules',
    caption: 'Per-device fingerprint tracker with audit trail',
    route: '/anti-gaming',
  },
  fixes: {
    image: 'fixes-dark.png',
    alt: 'Fixes: PRs ready to merge with their review and CI state, then every attempt with its outcome',
    caption: 'Every fix your agent tried, which ones are ready to merge, and why the rest stopped',
    route: '/fixes',
  },
  repo: {
    image: 'repo-dark.png',
    alt: 'Repo graph — branches grouped by CI status with live activity stream',
    caption: 'One branch per auto-fix attempt',
    route: '/fixes?view=prs',
  },
  'prompt-lab': {
    image: 'prompt-lab-dark.png',
    alt: 'AI prompts — Stage 1 / Stage 2 version tables and fine-tuning jobs',
    caption: 'A/B traffic split between active and candidate prompts',
    route: '/prompt-lab',
  },
  releases: {
    image: 'fixes-dark.png',
    alt: 'What went live — AI-drafted changelogs with reporter attribution',
    caption: 'Everyone whose report is in the release gets a message',
    route: '/releases',
  },
  judge: {
    image: 'judge-dark.png',
    alt: 'Fix quality scores — 12-week trend and prompt leaderboard',
    caption: 'Spot slipping reads before they reach your queue',
    route: '/judge',
  },
  health: {
    image: 'health-dark.png',
    alt: 'Integration health — per-function LLM cost and latency breakdown',
    caption: 'Real cost_usd per call with Langfuse deeplinks',
    route: '/health',
  },
  'qa-coverage': {
    image: 'qa-coverage-dark.png',
    video: 'qa-coverage-demo',
    alt: 'Robot tests — scheduled user-story tests with Firecrawl / Browserbase / local Playwright',
    caption: 'NL prompts or Playwright scripts on cron — failures thread to Slack',
    route: '/qa-coverage',
  },
  intelligence: {
    image: 'intelligence-dark.png',
    alt: 'Intelligence reports — weekly AI-generated bug digest',
    caption: 'The week in plain English: bug trends, how fast fixes land, and what to check next',
    route: '/portfolio?view=insights',
  },
  research: {
    image: 'research-dark.png',
    alt: 'Research notes — Firecrawl-powered findings pinned for the next loop',
    caption: 'Search the web with your Firecrawl key and attach what helps to the bug',
    route: '/research',
  },
  anomalies: {
    image: 'health-dark.png',
    alt: 'Anomaly detection — STL + Page-Hinkley on inbound adapter metrics',
    caption: 'A spike that starts right after a release files its own bug report',
    route: '/health?view=spikes',
  },
  iterate: {
    image: 'intelligence-dark.png',
    alt: 'Iterate (PDCA) — producer/critic loop with selectable personas',
    caption: 'One AI critiques the page, a second scores it, round after round',
    route: '/iterate',
  },
  drift: {
    image: 'inventory-dark.png',
    alt: 'Drift scanner — live app vs contract snapshot',
    caption: 'drift-walker compares inventory + OpenAPI + DB schema',
    route: '/health?view=schema',
  },
  settings: {
    image: 'settings-dark.png',
    alt: 'Settings — API keys, widget config, notification routing',
    caption: 'Bug alerts, spend limits, AI keys, web tools, voice reports and the SDK connection',
    route: '/settings',
  },
  storage: {
    image: 'storage-dark.png',
    alt: 'BYO storage — per-project S3 / R2 / GCS bucket form',
    caption: 'Your own bucket, with its access keys kept in Supabase Vault',
    route: '/team?view=storage',
  },
  integrations: {
    image: 'integrations-dark.png',
    alt: 'Integrations — Sentry / Langfuse / GitHub health probes',
    caption: 'Which tools are connected, what is broken, and the next step',
    route: '/integrations',
  },
  marketplace: {
    image: 'marketplace-dark.png',
    alt: 'Plugin marketplace — available and installed outbound plugins',
    caption: 'HMAC-signed webhooks per plugin',
    route: '/marketplace',
  },
  mcp: {
    image: 'mcp-dark.png',
    alt: 'MCP install — one-click Cursor deeplink and tool catalog',
    caption: '160 tools, twelve on by default · add them to Cursor with one click',
    route: '/mcp',
  },
  notifications: {
    image: 'notifications-dark.png',
    alt: 'Reporter notifications — outbound messages to bug reporters',
    caption: 'Show payload reveals exact JSON the SDK delivered',
    route: '/notifications',
  },
  cost: {
    image: 'health-dark.png',
    alt: 'Cost — LLM spend breakdown across pipelines',
    caption: 'Daily spend, a budget forecast, and the cost of each step and model',
    route: '/team?view=spend',
  },
  rewards: {
    image: 'rewards-dark.png',
    video: 'rewards-demo',
    alt: 'Rewards program — point rules, tier ladder, and contributor leaderboard',
    caption: 'Automatic report.submitted / report.triaged points + one-click preset install',
    route: '/rewards',
  },
  query: {
    image: 'query-dark.png',
    alt: 'Ask Your Data — natural-language SQL over bug data',
    caption: 'Read-only Postgres with saved queries sidebar',
    route: '/query',
  },
  'fine-tuning': {
    image: 'prompt-lab-dark.png',
    alt: 'Fine-tuning — export, train, promote a classifier',
    caption: 'Fine-tuning jobs queue beside prompt versions',
    route: '/prompt-lab',
  },
  teams: {
    image: 'projects-dark.png',
    alt: 'Organization members — roster, invite, role management',
    caption: 'Invite teammates after the first fix lands',
    route: '/team?view=members',
  },
  sso: {
    image: 'sso-dark.png',
    alt: 'SSO configuration — SAML 2.0 and OIDC identity providers',
    caption: 'Add your SAML identity provider and prove each email domain',
    route: '/team?view=sso',
  },
  audit: {
    image: 'audit-dark.png',
    alt: 'Audit log — append-only mutation history',
    caption: 'Export CSV for the next SOC 2 review',
    route: '/team?view=audit',
  },
  compliance: {
    image: 'compliance-dark.png',
    alt: 'Compliance — SOC 2 evidence and data residency',
    caption: 'PASS / WARN pills with inline JSON evidence',
    route: '/team?view=compliance',
  },
  billing: {
    image: 'billing-dark.png',
    alt: 'Billing — plan comparison and usage forecast',
    caption: 'Your plan, the diagnoses you used, your projected bill and your spend cap',
    route: '/team?view=billing',
  },
  explore: {
    image: 'explore-dark.png',
    video: 'explore-demo',
    alt: 'Codebase Atlas — ReactFlow graph coloured by architectural layer',
    caption: 'Semantic search over vector embeddings of indexed source files',
    route: '/explore',
  },
  ci: {
    image: 'ci-demo-poster.webp',
    alt: 'CI runners on a wide screen: what needs a look, machines running now, running jobs with time left, the week, the queue, job times with a spread bar, and the per-machine timeline',
    caption: 'Why is my fix still not merged? Who is waiting, on which machine, and for how long',
    route: '/ci',
  },
  checks: {
    image: 'checks-demo-poster.webp',
    alt: 'Checks: every automatic check for one app in a grid, failing ones first, each with its state and last run',
    caption: 'One grid answers "is my app OK?": red first, then what to fix, then what is not set up',
    route: '/checks',
  },
  queue: {
    image: 'queue-dark.png',
    alt: 'Processing queue — dead-letter viewer with retry actions',
    caption: 'worker_jobs with 14d throughput histogram',
    route: '/queue',
  },
}

/** Demo clip stem for an admin docs page: the entry's `video`, else `{page}-demo`. */
export function adminDemoVideo(page: string, entry: AdminScreenshotEntry): string | null {
  return entry.video === false ? null : entry.video ?? `${page}-demo`
}
