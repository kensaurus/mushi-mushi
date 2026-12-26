/**
 * FILE: apps/admin/src/lib/pageLinks.ts
 * PURPOSE: Route-to-related-links registry used by PageHelp and PageRelatedLinks.
 *
 * Each entry maps a route key (usually the pathname segment after the first /)
 * to an ordered list of PageFlowLink objects that are contextually adjacent to
 * that page. Centralised here so copy.ts and ui.tsx share the same source.
 */

export interface PageFlowLink {
  to: string
  label: string
  /** One-line description shown as a subtitle on the link card. */
  blurb?: string
}

/** Resolves the route key from a full pathname. Strips leading/trailing slashes
 *  and returns the first segment (e.g. "/inbox/" → "inbox"). */
export function resolveFlowPath(pathname: string): string {
  return pathname.replace(/^\/+|\/+$/g, '').split('/')[0] ?? ''
}

/** Returns the blurb string for a link (falls back to empty string). */
export function flowLinkBlurb(link: PageFlowLink): string {
  return link.blurb ?? ''
}

/** Route-key → related page links. Only the most useful 3–5 per page. */
export const PAGE_FLOW_LINKS: Record<string, PageFlowLink[]> = {
  // 1 · Connect
  onboarding: [
    { to: '/connect', label: 'Connect', blurb: 'SDK, editor and CLI' },
    { to: '/integrations/config', label: 'Integrations', blurb: 'Sentry, GitHub, Slack' },
    { to: '/reports', label: 'Bugs', blurb: 'Where the first report lands' },
  ],
  connect: [
    { to: '/onboarding', label: 'Set up', blurb: 'The three-step checklist' },
    { to: '/mcp', label: 'Editor agents', blurb: 'MCP keys and connections' },
    { to: '/integrations/config', label: 'Integrations', blurb: 'Sentry, GitHub, Slack' },
  ],
  // 5 · Ship & watch
  portfolio: [
    { to: '/reports', label: 'Bugs', blurb: 'Open reports for the selected app' },
    { to: '/releases', label: 'What went live', blurb: 'What shipped, with reporter credit' },
    { to: '/projects', label: 'Manage apps', blurb: 'Create, rename and archive apps' },
  ],
  // Account
  projects: [
    { to: '/portfolio', label: 'All apps', blurb: 'Every app side by side' },
    { to: '/settings', label: 'Settings', blurb: 'AI keys and alerts' },
    { to: '/team', label: 'Team', blurb: 'Members and billing' },
  ],
  team: [
    { to: '/projects', label: 'Manage apps', blurb: 'The apps this team owns' },
    { to: '/settings', label: 'Settings', blurb: 'AI keys and alerts' },
  ],
  // "To-do" retired into the Fixes queue (ADR 0075 batch 2); Home still linked it (live walk 2026-12-01, N10).
  dashboard: [
    { to: '/fixes', label: 'Fixes', blurb: 'What needs you: fixes to review and decisions' },
    { to: '/reports', label: 'Bugs', blurb: 'Every report, newest first' },
    { to: '/releases', label: 'What went live', blurb: 'What shipped' },
  ],
  inbox: [
    { to: '/dashboard', label: 'Home', blurb: 'How your app is doing' },
    { to: '/reports', label: 'Bugs', blurb: 'Every report' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fix attempts and their PRs' },
  ],
  reports: [
    { to: '/graph', label: 'Same bug, many reports', blurb: 'Reports that read alike' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fix attempts for these bugs' },
    { to: '/lessons', label: 'Rules for your agent', blurb: 'Rules learned from repeats' },
  ],
  graph: [
    { to: '/reports', label: 'Bugs', blurb: 'Every report, newest first' },
    { to: '/explore', label: 'Code map', blurb: 'Where a bug lives in the code' },
    { to: '/lessons', label: 'Rules for your agent', blurb: 'Rules learned from repeats' },
  ],
  voice: [
    { to: '/reports', label: 'Bugs', blurb: 'Reports filed by voice' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fixes started by voice' },
  ],
  'anti-gaming': [
    { to: '/reports', label: 'Bugs', blurb: 'Reports from flagged devices' },
    { to: '/rewards', label: 'Thank-you points', blurb: 'Points the flags hold back' },
  ],
  fixes: [
    { to: '/repo', label: 'Pull requests', blurb: 'Every open PR, with Merge' },
    { to: '/reports', label: 'Bugs', blurb: 'The report behind each fix' },
    { to: '/judge', label: 'Triage grading', blurb: 'How good the diagnoses are' },
  ],
  repo: [
    { to: '/fixes', label: 'Fixes', blurb: 'Attempts behind each branch' },
    { to: '/releases', label: 'What went live', blurb: 'What a merge shipped' },
    { to: '/integrations/config', label: 'Integrations', blurb: 'GitHub connection' },
  ],
  'ux-runs': [
    { to: '/timeline', label: 'Timeline', blurb: 'Every screen, release by release' },
    { to: '/repo', label: 'Pull requests', blurb: 'Merge a run’s PR' },
    { to: '/design', label: 'Matching colors and sizes', blurb: 'Tokens a run touched' },
    { to: '/reports', label: 'Bugs', blurb: 'Screens filed as bugs' },
  ],
  timeline: [
    { to: '/releases', label: 'What went live', blurb: 'Publish the next release' },
    { to: '/reports', label: 'Bugs', blurb: 'The bugs each release fixed' },
  ],
  personas: [
    { to: '/first-user-test', label: 'First visit test', blurb: 'Test as one of them' },
    { to: '/ux-runs?view=scorecard', label: 'UX scorecard', blurb: 'Every page scored' },
    { to: '/settings', label: 'Settings', blurb: 'AI keys and alerts' },
  ],
  iterate: [
    { to: '/ux-runs', label: 'Screen repairs', blurb: 'Screen-by-screen agent runs' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fix attempts' },
  ],
  explore: [
    { to: '/reports', label: 'Bugs', blurb: 'Bugs by file' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fixes touching these files' },
    { to: '/graph', label: 'Same bug, many reports', blurb: 'The parts several bugs name' },
  ],
  judge: [
    { to: '/lessons', label: 'Rules for your agent', blurb: 'Low scores become rules' },
    { to: '/prompt-lab', label: 'AI prompts', blurb: 'The prompts being graded' },
    { to: '/reports', label: 'Bugs', blurb: 'The graded reports' },
  ],
  lessons: [
    { to: '/reports', label: 'Bugs', blurb: 'Reports behind each lesson' },
    { to: '/judge', label: 'Triage grading', blurb: 'Where lessons come from' },
    { to: '/graph', label: 'Same bug, many reports', blurb: 'Groups worth a lesson' },
  ],
  'prompt-lab': [
    { to: '/judge', label: 'Triage grading', blurb: 'Scores for each prompt' },
    { to: '/lessons', label: 'Rules for your agent', blurb: 'Rules the prompts follow' },
  ],
  recipe: [
    { to: '/fullstack-audit', label: 'Front to back check', blurb: 'Every check, with findings' },
    { to: '/design', label: 'Matching colors and sizes', blurb: 'Tokens and drift' },
    { to: '/health', label: 'Mushi Mushi health', blurb: 'Mushi Mushi’s AI calls and jobs' },
  ],
  'fullstack-audit': [
    { to: '/recipe', label: 'What it is built from', blurb: 'What the app is made of' },
    { to: '/inventory', label: 'What people can do', blurb: 'The pages being checked' },
    { to: '/health', label: 'Mushi Mushi health', blurb: 'Mushi Mushi’s AI calls and jobs' },
  ],
  'qa-coverage': [
    { to: '/reports', label: 'Bugs', blurb: 'Bugs a failing test found' },
    { to: '/inventory', label: 'What people can do', blurb: 'Stories the tests cover' },
  ],
  design: [
    { to: '/ux-runs', label: 'Screen repairs', blurb: 'Fix screens screen by screen' },
    { to: '/recipe', label: 'What it is built from', blurb: 'Where tokens come from' },
  ],
  inventory: [
    { to: '/fullstack-audit', label: 'Front to back check', blurb: 'Crawl and contract checks' },
    { to: '/qa-coverage', label: 'Robot tests', blurb: 'Tests for each story' },
  ],
  content: [
    { to: '/reports', label: 'Bugs', blurb: 'Reports about content' },
    { to: '/judge', label: 'Triage grading', blurb: 'How content is scored' },
  ],
  health: [
    { to: '/integrations/config', label: 'Integrations', blurb: 'Connections and probes' },
    { to: '/fullstack-audit', label: 'Front to back check', blurb: 'Every check, with findings' },
  ],
  releases: [
    { to: '/timeline', label: 'Timeline', blurb: 'Screens before and after each release' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fixes in each release' },
    { to: '/repo', label: 'Pull requests', blurb: 'Merge what ships next' },
    { to: '/notifications', label: 'Answers to reporters', blurb: 'What reporters were told' },
  ],
  experiments: [
    { to: '/releases', label: 'What went live', blurb: 'What shipped' },
    { to: '/ux-runs', label: 'Screen repairs', blurb: 'Variants from a screen repair' },
  ],
  research: [
    { to: '/reports', label: 'Bugs', blurb: 'Pin evidence to a bug' },
    { to: '/lessons', label: 'Rules for your agent', blurb: 'Turn evidence into a rule' },
  ],
  // The Integrations page had its own second "Related:" row; its links live here now.
  integrations: [
    { to: '/mcp', label: 'Editor agents', blurb: 'Connect your editor' },
    { to: '/skills', label: 'Agent skills', blurb: 'Skills your agent can run' },
    { to: '/notifications', label: 'Answers to reporters', blurb: 'What reporters see' },
    { to: '/health', label: 'Mushi Mushi health', blurb: 'Probe history' },
  ],
  mcp: [
    { to: '/connect', label: 'Connect', blurb: 'One-click editor install' },
    { to: '/skills', label: 'Agent skills', blurb: 'Skills your agent can run' },
    { to: '/integrations/config', label: 'Integrations', blurb: 'Cloud fix agents' },
  ],
  skills: [
    { to: '/mcp', label: 'Editor agents', blurb: 'Run skills from your editor' },
    { to: '/fixes', label: 'Fixes', blurb: 'Fixes a skill produced' },
  ],
  notifications: [
    { to: '/integrations/config#alerts', label: 'Alert routing', blurb: 'Which events reach Slack or Discord' },
    { to: '/releases', label: 'What went live', blurb: 'Tell reporters what shipped' },
    { to: '/reports', label: 'Bugs', blurb: 'The reports behind each update' },
  ],
  // No marketplace entry: its "Set up from Integrations:" row already links there (2026-11-19:
  // "Related: Integrations" was the third link to the same page).
  queue: [
    { to: '/reports', label: 'Bugs', blurb: 'Reports being processed' },
    { to: '/health', label: 'Mushi Mushi health', blurb: 'Mushi Mushi’s scheduled jobs' },
  ],
  // The sidebar's own names (round-3 review 2026-11-19: "Dashboard · Explore · SDK Setup").
  settings: [
    { to: '/dashboard', label: 'Home', blurb: 'See the effect of your config' },
    { to: '/explore', label: 'Code map', blurb: 'Browse indexed codebase' },
    { to: '/onboarding', label: 'Set up', blurb: 'Install the bug widget' },
  ],
  sdk: [
    { to: '/settings', label: 'Settings', blurb: 'API keys and project config' },
    { to: '/dashboard', label: 'Dashboard', blurb: 'Verify SDK is sending data' },
    { to: '/mcp', label: 'MCP Setup', blurb: 'Model Context Protocol server' },
  ],
}
