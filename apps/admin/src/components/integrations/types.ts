/**
 * FILE: apps/admin/src/components/integrations/types.ts
 * PURPOSE: Static metadata + shared types for the IntegrationsPage. Keeping
 *          the field defs out of the page lets us evolve copy without
 *          touching orchestration.
 */

import type { ComponentType } from 'react'
import {
  IconSentry,
  IconLangfuse,
  IconGithub,
  IconCursorCloud,
  IconClaudeCode,
  IconJira,
  IconPagerDuty,
} from '../icons'

/** Narrow union for *platform* integrations — the SDK-feeding services
 *  (Sentry / Langfuse / GitHub code-repo) that have first-class card slots
 *  on the page. Kept narrow so `Record<Kind, …>` literals stay exhaustive. */
export type Kind = 'sentry' | 'langfuse' | 'github' | 'cursor_cloud' | 'claude_code_agent' | 'linear'

/** Where an effective credential value came from. */
export type FieldSource = 'project' | 'org' | 'env' | null

export interface PlatformResponse {
  platform: Partial<Record<Kind, Record<string, unknown>>>
  /** Per-field origin map returned by GET /platform. Undefined for older API responses. */
  sourceByField?: Record<string, FieldSource>
  /** The organization the project belongs to (for bulk-apply). */
  organizationId?: string | null
  /** False for members and viewers: credential writes are owner/admin only. */
  canManage?: boolean
}

export interface HealthRow {
  id: string
  kind: string
  status: 'ok' | 'degraded' | 'down' | 'unknown'
  latency_ms: number | null
  message: string | null
  source: string
  checked_at: string
}

/** Named validator picked by the card at render time. Kept as a string
 *  union (rather than a function reference) so this types module stays
 *  pure data — easy to serialise, easy to snapshot-test, and cheap for the
 *  card to look up via `resolveValidator()` in `lib/validators.ts`. */
type FieldValidatorName =
  | 'url'
  | 'httpsUrl'
  | 'email'
  | 'sentryDsn'
  | 'slug'
  | 'sentrySlugList'
  | 'token'
  | 'tokenLong'
  | 'jiraProjectKey'
  | 'githubRepoUrl'
  | 'pagerdutyRoutingKey'

export interface PlatformFieldDef {
  name: string
  label: string
  placeholder: string
  type?: 'text' | 'password' | 'url'
  help: string
  required?: boolean
  /** Optional id into `apps/admin/src/lib/configDocs.ts`. When set, the
   *  per-field input renders the rich `<ConfigHelp>` popover next to the
   *  label in addition to the short `help` hover-string. */
  helpId?: string
  /** Named validator from `lib/validators.ts`. Card resolves this to a
   *  real validator function. Empty / undefined = no validation. */
  validator?: FieldValidatorName
  /** Comma-separated in the form, a string array on the wire
   *  (see lib/platformIntegrationForm.ts). */
  list?: boolean
  /**
   * Required to connect the card, but not to change its other fields: Cursor
   * work also runs on the organization's keys (Settings > AI keys), so an app
   * with no key of its own still sets its model here (2026-12-05: kensaur.us's
   * model could not be changed, "Required: API Key").
   */
  requiredToConnectOnly?: boolean
}

export interface PlatformDef {
  kind: Kind
  label: string
  whyItMatters: string
  /**
   * Concrete capabilities the platform unlocks once configured. Rendered as a
   * tight bullet list under whyItMatters so the user can see "what do I get
   * for connecting this?" before they hand over a token.
   */
  capabilitiesOnceConnected: string[]
  fields: PlatformFieldDef[]
  /** Icon component (from icons.tsx) to render in the card header. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic icon component type
  Icon: ComponentType<any>
  /** Tailwind text color class for the service brand tint. */
  color: string
  /** Domain used to fetch the real brand favicon via Google's favicon CDN.
   *  e.g. "sentry.io", "langfuse.com" */
  domain: string
  /** URL to open when the user clicks the external link icon. */
  externalUrl: string
  /** Documentation/setup URL shown in the card when not configured. */
  docsUrl?: string
  /** Direct link to the vendor console where credentials are created. */
  consoleUrl?: string
  /** Label for the console link button (defaults to "Open console"). */
  consoleLabel?: string
  /** Numbered steps shown before / during configuration. */
  setupSteps?: string[]
  /**
   * Grouping hint for the Integrations page UI.
   *  - 'required' — your code and errors: GitHub (fixes as PRs), Sentry (optional)
   *  - 'fix-agent' — pick one AI agent to run the fix step (Cursor Cloud, Claude Code)
   *  - 'advanced' — tracing Mushi's own AI calls in your Langfuse; never needed,
   *    so it sits folded away (it read as one of three to connect, 2026-10-28)
   */
  group?: 'required' | 'fix-agent' | 'advanced'
  /**
   * Another integration kind that must be configured before this one works.
   * When set, the card renders a blocking banner with a link to the dependency.
   */
  dependsOn?: Kind
  /**
   * Inbound webhook path on the hosted API, with `{projectId}` substituted at
   * render time. When set, the card shows a copyable receive-URL so the user
   * can paste it straight into the vendor's webhook settings.
   */
  webhookPath?: string
}

/** Linear lives on its own OAuth card (LinearIntegrationCard); Vercel is a
 *  deploy target shown under Deployment readiness, not a routing destination. */
export interface RoutingProviderDef {
  type: 'jira' | 'github' | 'pagerduty'
  /** The kind key used in integration_health_history. 'github' routing maps to
   *  'github_issues' to avoid colliding with the platform GitHub (code-repo). */
  healthKind: 'jira' | 'github_issues' | 'pagerduty'
  label: string
  whyItMatters: string
  capabilitiesOnceConnected: string[]
  fields: PlatformFieldDef[]
  /** Icon component (from icons.tsx) to render in the card header. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic icon component type
  Icon: ComponentType<any>
  /** Tailwind text color class for the service brand tint. */
  color: string
  /** Domain used to fetch the real brand favicon via Google's favicon CDN.
   *  e.g. "atlassian.com", "linear.app" */
  domain: string
  /** URL to open when the user clicks the external link icon. */
  externalUrl: string
  /** Numbered guide steps shown when not yet configured. */
  setupSteps?: string[]
}

export interface RoutingIntegration {
  id: string
  integration_type: string
  config: Record<string, unknown>
  is_active: boolean
  last_synced_at: string | null
}

export interface IntegrationStats {
  hasAnyProject?: boolean
  projectId?: string | null
  projectName?: string | null
  platformTotal: number
  platformConnected: number
  platformHealthy: number
  platformDown: number
  /** Connected, not failing, but not proven working (never tested, stale, or no inbound event yet). */
  platformAttention?: number
  routingActive: number
  routingPaused: number
  routingTotal: number
  lastProbeAt: string | null
  topPriority?: IntegrationTopPriority
  topPriorityLabel?: string | null
  topPriorityTo?: string | null
}

type IntegrationTopPriority =
  | 'no_project'
  | 'platform_down'
  | 'incomplete'
  | 'attention'
  | 'empty'
  | 'healthy'

export const EMPTY_INTEGRATION_STATS: IntegrationStats = {
  hasAnyProject: false,
  projectId: null,
  projectName: null,
  platformTotal: 3,
  platformConnected: 0,
  platformHealthy: 0,
  platformDown: 0,
  routingActive: 0,
  routingPaused: 0,
  routingTotal: 0,
  lastProbeAt: null,
  topPriority: 'no_project',
  topPriorityLabel: null,
  topPriorityTo: null,
}

/**
 * Platform def groups:
 *   group 'required' — infra the loop needs to run (wire these first)
 *   group 'fix-agent' — pick exactly one AI agent for the fix step
 *
 * The IntegrationsPage uses this to render two sections:
 *   "Required — connect all three" / "Pick a fix agent — connect one"
 */
export const PLATFORM_DEFS: PlatformDef[] = [
  {
    kind: 'sentry',
    label: 'Sentry',
    group: 'required',
    Icon: IconSentry,
    color: 'text-accent',
    domain: 'sentry.io',
    externalUrl: 'https://sentry.io',
    docsUrl: 'https://docs.sentry.io/api/auth/',
    consoleUrl: 'https://sentry.io/settings/account/api/auth-tokens/',
    consoleLabel: 'Create Sentry auth token',
    setupSteps: [
      'Open Sentry → Settings → Account → Auth Tokens → Create New Token.',
      'Grant project:read, event:read and event:write (event:write lets a merged Mushi Mushi fix resolve the Sentry issue).',
      'Copy the org slug from your Sentry URL: sentry.io/organizations/{org-slug}/.',
      'Paste org slug + token below, then Save → Test connection.',
      'To route errors INTO Mushi Mushi: Sentry → Settings → Developer Settings → create an internal integration with the receive URL below as its webhook URL (resources: issue, event_alert), then paste its Client Secret as the webhook secret here. Existing issues: use Import below.',
    ],
    whyItMatters: 'Optional. Errors Sentry already catches become bugs here, one per Sentry issue, each with a plain-English read and a fix ready to start. When either side marks it resolved, so does the other.',
    capabilitiesOnceConnected: [
      'Each Sentry alert becomes one bug here, sorted and ready to fix; a regression reopens it instead of adding a copy',
      'Each bug gets the matching Sentry stack trace and breadcrumbs',
      "Sentry's own root-cause hints (Seer) help sort the bug",
      'Sentry user feedback becomes bugs here too',
      'Merging a Mushi Mushi fix resolves the Sentry issue, and resolving it in Sentry closes the bug here',
    ],
    webhookPath: '/v1/webhooks/sentry?projectId={projectId}',
    fields: [
      { name: 'sentry_org_slug', label: 'Org slug', placeholder: 'e.g. my-company', help: 'The segment after sentry.io/organizations/ in your Sentry URL.', required: true, helpId: 'integrations.sentry.org_slug', validator: 'slug' },
      { name: 'sentry_project_slug', label: 'Project slug', placeholder: 'e.g. web-app', help: 'Optional — narrows event search to one project (faster enrichment).', helpId: 'integrations.sentry.project_slug', validator: 'slug' },
      { name: 'sentry_extra_project_slugs', label: 'More Sentry projects', placeholder: 'e.g. api, worker', help: 'Optional — other Sentry projects this app reports to (say a backend), comma-separated, up to 10. Import can pull from any of them.', validator: 'sentrySlugList', list: true },
      { name: 'sentry_auth_token_ref', label: 'Auth token', placeholder: 'sntrys_… or sntryu_…', type: 'password', help: 'Auth token with project:read + event:read (import, enrichment) and event:write (resolve on merge). Create at sentry.io/settings/account/api/auth-tokens/.', required: true, helpId: 'integrations.sentry.auth_token', validator: 'token' },
      { name: 'sentry_dsn', label: 'DSN (optional)', placeholder: 'e.g. https://<key>@o0.ingest.sentry.io/<project-id>', help: 'Optional. Mushi Mushi sends nothing to it; it only marks this app as reporting crashes to Sentry. Import, enrichment and resolve-on-merge use the org slug and auth token.', helpId: 'settings.general.sentry_dsn', validator: 'sentryDsn' },
      { name: 'sentry_webhook_secret', label: 'Webhook secret', placeholder: 'Paste the Client Secret from Sentry', type: 'password', help: 'The Client Secret of the Sentry internal integration whose webhook URL is the receive URL on this card. Sentry signs every delivery with it.', helpId: 'settings.general.sentry_webhook_secret', validator: 'token' },
    ],
  },
  {
    kind: 'langfuse',
    label: 'Langfuse',
    group: 'advanced',
    Icon: IconLangfuse,
    color: 'text-ok',
    domain: 'langfuse.com',
    externalUrl: 'https://cloud.langfuse.com',
    docsUrl: 'https://langfuse.com/docs/get-started',
    consoleUrl: 'https://cloud.langfuse.com',
    consoleLabel: 'Open Langfuse',
    setupSteps: [
      'Sign in to Langfuse (cloud.langfuse.com or us.cloud.langfuse.com for US region).',
      'Open your project → Settings → API Keys → Create new key pair.',
      'Copy the public key (pk-lf-…) and secret key (sk-lf-…).',
      'Paste host + both keys below. US cloud host: https://us.cloud.langfuse.com',
    ],
    whyItMatters: 'Optional. Sends a trace of every AI call Mushi Mushi makes for this app (the diagnosis, the screenshot read, the fix) to your own Langfuse, with the exact prompt, answer and cost.',
    capabilitiesOnceConnected: [
      'One-click trace links on every classification, judge run, and fix attempt',
      'Per-call cost + latency surfaced in /health and /billing',
      'Replay any failing prompt against a different model from the Prompt Lab',
    ],
    fields: [
      { name: 'langfuse_host', label: 'Host', placeholder: 'e.g. https://us.cloud.langfuse.com', type: 'url', help: 'Langfuse base URL — US cloud: https://us.cloud.langfuse.com, EU: https://cloud.langfuse.com', required: true, helpId: 'integrations.langfuse.host', validator: 'httpsUrl' },
      { name: 'langfuse_public_key_ref', label: 'Public key', placeholder: 'pk-lf-…', type: 'password', help: 'From Langfuse → Project Settings → API Keys.', required: true, helpId: 'integrations.langfuse.public_key', validator: 'token' },
      { name: 'langfuse_secret_key_ref', label: 'Secret key', placeholder: 'sk-lf-…', type: 'password', help: 'Secret half of the API key pair — never share publicly.', required: true, helpId: 'integrations.langfuse.secret_key', validator: 'token' },
    ],
  },
  {
    kind: 'github',
    label: 'GitHub (code repo)',
    group: 'required',
    Icon: IconGithub,
    color: 'text-fg',
    domain: 'github.com',
    externalUrl: 'https://github.com',
    docsUrl: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
    consoleUrl: 'https://github.com/settings/tokens?type=beta',
    consoleLabel: 'Create GitHub PAT',
    setupSteps: [
      'Create a fine-grained PAT at github.com/settings/tokens?type=beta.',
      'Grant Contents: Read and write + Pull requests: Read and write on the target repo, and Actions: Read and write so Mushi Mushi can re-run failed CI.',
      'Paste the full repo URL (https://github.com/owner/repo) and the token below.',
      'Optional: add a webhook secret so CI check-runs sync back to Fix cards.',
    ],
    whyItMatters: 'Mushi Mushi opens each fix as a draft pull request on this repo. Add a webhook secret and every fix shows whether its checks passed, without leaving Mushi Mushi.',
    capabilitiesOnceConnected: [
      'Start fixes that open draft PRs on a feature branch',
      'CI check-run conclusions sync back into the Fix card (PR open / CI passing / failing)',
      'Pre-emptive code-context retrieval so the fix prompt has the surrounding lines',
    ],
    fields: [
      { name: 'github_repo_url', label: 'Repo URL', placeholder: 'e.g. https://github.com/owner/repo', type: 'url', help: 'Full HTTPS URL to the repo Mushi Mushi should patch. SSH URLs are normalized server-side.', required: true, helpId: 'integrations.github.repo_url', validator: 'githubRepoUrl' },
      { name: 'github_default_branch', label: 'Default branch', placeholder: 'main', help: 'Defaults to "main" if blank. Change for repos that branch from "master" or "develop".', helpId: 'integrations.github.default_branch' },
      { name: 'github_installation_token_ref', label: 'Installation token', placeholder: 'ghs_… or ghp_…', type: 'password', help: 'GitHub App installation token (preferred) or fine-grained PAT. Needs Contents:write + Pull requests:write.', required: true, helpId: 'integrations.github.installation_token', validator: 'token' },
      { name: 'github_webhook_secret', label: 'Webhook secret', placeholder: 'Optional: a long random value', type: 'password', help: 'HMAC secret. Set the same value in GitHub repo Settings → Webhooks (events: Check runs, Check suites).', helpId: 'integrations.github.webhook_secret', validator: 'token' },
    ],
  },
  {
    kind: 'cursor_cloud',
    label: 'Cursor Cloud',
    group: 'fix-agent',
    dependsOn: 'github',
    Icon: IconCursorCloud,
    color: 'text-info',
    domain: 'cursor.com',
    externalUrl: 'https://cursor.com/dashboard/integrations',
    docsUrl: 'https://cursor.com/docs/cloud-agent/api/endpoints',
    consoleUrl: 'https://cursor.com/dashboard/integrations',
    consoleLabel: 'Create Cursor API key',
    setupSteps: [
      'Open cursor.com/dashboard/integrations → API Keys → Create.',
      'Copy the crsr_… key and paste it in the API Key field below.',
      'Connect GitHub in the GitHub card first — Cursor agents need a repo URL + token.',
      'Click Save → Test connection. Then use ◆ Send to Cursor on any report.',
    ],
    whyItMatters: 'When a critical bug comes in, Mushi Mushi starts a Cursor cloud agent that writes the fix and opens a draft pull request on your repo.',
    capabilitiesOnceConnected: [
      'Start a Cursor agent on its own when severity ≥ critical',
      'Cursor opens a signed draft PR — visible in the Fix card timeline',
      'Agent screenshots, logs, and run artifacts surfaced directly in Mushi Mushi',
      'Use "Send to Cursor" from any report to trigger on-demand',
    ],
    fields: [
      { name: 'cursor_api_key_ref', label: 'API Key', placeholder: 'crsr_…', type: 'password', help: 'Create at cursor.com/dashboard/integrations → API Keys. Not needed to change the model when the app runs on the Cursor keys in Settings > AI keys.', required: true, requiredToConnectOnly: true, helpId: 'integrations.cursor_cloud.api_key', validator: 'token' },
      { name: 'cursor_default_model', label: 'Default model', placeholder: 'e.g. grok-4.7', help: 'Pick from this app\'s Cursor models. A setting such as reasoning effort shows under the model. Required: with no model, no Cursor agent starts. If the list does not load, or the id is not listed, type it and add settings after a ?, e.g. grok-4.7?reasoning_effort=xhigh.', helpId: 'integrations.cursor_cloud.default_model' },
      { name: 'cursor_fallback_model', label: 'Fallback model', placeholder: 'e.g. claude-opus-5-5', help: 'Tried once when an agent making the changes you asked for fails with no message. Leave it empty to use the last-round model from your review settings, if one is set.', helpId: 'integrations.cursor_cloud.fallback_model' },
      { name: 'cursor_auto_create_pr', label: 'Auto-create PRs', placeholder: 'true', help: 'When enabled (default), Cursor automatically opens a signed draft PR when the agent finishes. Disable to review the branch first.', helpId: 'integrations.cursor_cloud.auto_create_pr' },
    ],
  },
  {
    kind: 'claude_code_agent',
    label: 'Claude Code Agent',
    group: 'fix-agent',
    dependsOn: 'github',
    Icon: IconClaudeCode,
    color: 'text-warn',
    domain: 'anthropic.com',
    externalUrl: 'https://docs.anthropic.com/en/docs/claude-code',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/github-actions',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    consoleLabel: 'Create Anthropic key',
    setupSteps: [
      'Save an Anthropic API key below (used for Mushi Mushi health probes only).',
      'Copy the mushi-claude-fix workflow into your repo via the checklist below.',
      'Add ANTHROPIC_API_KEY as a GitHub Actions secret in your repo.',
      'Run the workflow yourself with a repository_dispatch event. Mushi Mushi does not send it yet: to have Mushi Mushi open fix PRs, use Cursor Cloud or the GitHub cloud agent.',
    ],
    whyItMatters:
      'A GitHub Actions workflow for your repo that runs the Claude Code CLI on a fix prompt, commits a fix branch and opens a draft PR. Keys stay in your GitHub secrets (BYOK). Mushi Mushi checks the key and hands you the workflow; it does not trigger the workflow yet.',
    capabilitiesOnceConnected: [
      'A health check on your Anthropic key',
      'A ready-made workflow file that listens for your repository_dispatch event',
      'Draft PRs the workflow opens are tagged with the Mushi Mushi fix id',
    ],
    fields: [
      {
        name: 'claude_api_key_ref',
        label: 'Anthropic API key',
        placeholder: 'sk-ant-…',
        type: 'password',
        help:
          'Stored in Mushi Mushi vault for health probes only. The actual fix run uses ANTHROPIC_API_KEY in your GitHub repo secrets.',
        required: true,
        helpId: 'integrations.claude_code_agent.api_key',
        validator: 'token',
      },
      {
        name: 'claude_workflow_event',
        label: 'Workflow event',
        placeholder: 'mushi_claude_fix',
        help: 'repository_dispatch event type. Must match `on.repository_dispatch.types` in your workflow YAML.',
        helpId: 'integrations.claude_code_agent.workflow_event',
      },
    ],
  },
]

export const ROUTING_PROVIDERS: RoutingProviderDef[] = [
  {
    type: 'jira',
    healthKind: 'jira',
    label: 'Jira',
    Icon: IconJira,
    color: 'text-info',
    domain: 'atlassian.com',
    externalUrl: 'https://id.atlassian.com',
    setupSteps: [
      'Go to id.atlassian.com → Security → API tokens → Create API token.',
      'Copy your Atlassian email + the API token.',
      'Paste your Jira Base URL (e.g. https://acme.atlassian.net).',
      'Enter the Project Key (e.g. BUG) for the project that should receive issues.',
      'Click Save → Test connection. High-severity reports will now open Jira tickets automatically.',
    ],
    whyItMatters: 'Triaged reports become Jira tickets in the project of your choice. Severity maps to Jira priority.',
    capabilitiesOnceConnected: [
      'Auto-create Jira issues for high-severity reports',
      'Map Mushi Mushi severity to Jira priority + status transitions',
      'Two-way link: closing the Jira issue resolves the Mushi Mushi report',
    ],
    fields: [
      { name: 'baseUrl', label: 'Base URL', placeholder: 'e.g. https://your-team.atlassian.net', type: 'url', help: 'Your Atlassian Cloud or Server base URL.', required: true, helpId: 'integrations.routing.jira.base_url', validator: 'httpsUrl' },
      { name: 'email', label: 'User email', placeholder: 'e.g. jira-bot@example.com', help: 'Email of the Jira user owning the API token.', required: true, helpId: 'integrations.routing.jira.email', validator: 'email' },
      { name: 'apiToken', label: 'API token', placeholder: 'ATATT…', type: 'password', help: 'Create at id.atlassian.com → Security → API tokens.', required: true, helpId: 'integrations.routing.jira.api_token', validator: 'tokenLong' },
      { name: 'projectKey', label: 'Project key', placeholder: 'BUG', help: 'Short uppercase code prefixing every issue (e.g. BUG-123).', required: true, helpId: 'integrations.routing.jira.project_key', validator: 'jiraProjectKey' },
    ],
  },
  {
    type: 'github',
    healthKind: 'github_issues',
    label: 'GitHub Issues',
    Icon: IconGithub,
    color: 'text-fg',
    domain: 'github.com',
    externalUrl: 'https://github.com',
    setupSteps: [
      'Create a fine-grained PAT at github.com/settings/tokens?type=beta.',
      'Grant Issues: Read and write on the target public tracker repo.',
      'Paste the owner (org or username), repo name, and PAT below.',
      'Click Save → Test connection. Issues will appear when reports reach high/critical severity.',
    ],
    whyItMatters: 'Open GitHub Issues directly in your repo. Different repo than the auto-fix code repo — this is for tracking, not patching.',
    capabilitiesOnceConnected: [
      'Open GitHub Issues with severity + category as labels',
      'Public issue tracker option (separate repo from the code repo)',
      'Closes the issue automatically when the linked report is resolved',
    ],
    fields: [
      { name: 'token', label: 'Personal access token', placeholder: 'ghp_...', type: 'password', help: 'Fine-grained PAT with Issues:write on the target repo.', required: true, helpId: 'integrations.routing.github_issues.token', validator: 'token' },
      { name: 'owner', label: 'Owner', placeholder: 'e.g. your-org', help: 'Org or user that owns the repo.', required: true, helpId: 'integrations.routing.github_issues.owner', validator: 'slug' },
      { name: 'repo', label: 'Repo', placeholder: 'public-tracker', help: 'Repository name (no owner prefix).', required: true, helpId: 'integrations.routing.github_issues.repo', validator: 'slug' },
    ],
  },
  {
    type: 'pagerduty',
    healthKind: 'pagerduty',
    label: 'PagerDuty',
    Icon: IconPagerDuty,
    color: 'text-ok',
    domain: 'pagerduty.com',
    externalUrl: 'https://app.pagerduty.com',
    setupSteps: [
      'In PagerDuty: Services → (your service) → Integrations → Add integration → Events API v2.',
      'Copy the 32-character Integration key.',
      'Paste it in the Routing key field below.',
      'Click Save → Test connection. Mushi Mushi will page on-call when severity reaches critical.',
    ],
    whyItMatters: 'Page on-call when severity ≥ critical. Routes through Events API v2.',
    capabilitiesOnceConnected: [
      'Page the on-call when severity = critical',
      'De-dupes incidents per fingerprint to avoid alert storms',
      'Auto-resolve the incident when the linked report is closed',
    ],
    fields: [
      { name: 'routingKey', label: 'Routing key', placeholder: '32-char integration key', type: 'password', help: 'Events API v2 integration key from PagerDuty service.', required: true, helpId: 'integrations.routing.pagerduty.routing_key', validator: 'pagerdutyRoutingKey' },
    ],
  },
]
