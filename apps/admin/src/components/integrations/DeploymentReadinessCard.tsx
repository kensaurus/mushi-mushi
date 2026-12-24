/**
 * FILE: apps/admin/src/components/integrations/DeploymentReadinessCard.tsx
 * PURPOSE: Closes the loop between "Mushi just dispatched a fix" and
 *          "the user reviewed + shipped it safely". The card surfaces
 *          three things the user explicitly asked for:
 *
 *            1. Branch-protection guidance for the `mushi/fix-*` branches
 *               the worker opens (so an auto-PR can't ship without review).
 *            2. Vercel / Netlify / Cloudflare preview integration so each
 *               fix PR ships a temporary preview the reviewer can click.
 *            3. AWS / GitHub-Actions deploy hints so production releases
 *               stay gated even when the fix worker is highly confident.
 *
 *          We deliberately do not auto-write to GitHub here -- this card
 *          is informational + copy-paste-able. The "Open settings" links
 *          deep-link straight to the right GitHub or Vercel page on the
 *          user's own repo, derived from the connected `repo_url`.
 */

import { useEffect, useMemo, useState } from 'react'
import { Card, Badge } from '../../components/ui'
import { Btn, CopyButton, Tooltip } from '../ui'
import { apiFetch } from '../../lib/supabase'
import { isGithubHostname } from '../../lib/githubUrl'
import { CHIP_TONE } from '../../lib/chipTone'
import { HelpNote } from '../ui/HelpNote'

interface Props {
  /** Active project id -- the card fetches its own `repo_url` from
   *  `/v1/admin/projects/:id/codebase/stats` so the parent doesn't
   *  need to thread the value through. When null the card degrades
   *  to a "select a project first" state. */
  projectId: string | null
  /** Mushi GitHub App installed flag from the integrations payload.
   *  Drives the CTA copy -- a repo without the app needs to install
   *  it first before any of these guards become enforceable. */
  githubAppInstalled: boolean
  /** Vercel project slug for the deploy-preview shortcut. Optional --
   *  null falls back to a "Connect to Vercel" generic CTA. */
  vercelProjectSlug?: string | null
  /** Go to an in-page target that may not be on screen (Integrations opens the GitHub drawer). */
  onAnchorJump?: (anchorId: string) => void
}

interface CodebaseStatsLite {
  repo_url: string | null
  /** The repo's own default branch; an older server may leave it out. */
  default_branch?: string | null
}

interface RepoCoords {
  owner: string
  repo: string
  base: string
}

/** Parses a `https://github.com/owner/repo` URL down to coords used
 *  to build the deep links. Returns null for non-GitHub repos so the
 *  card can degrade to read-only copy. */
function parseRepoUrl(url: string | null): RepoCoords | null {
  if (!url) return null
  try {
    const u = new URL(url)
    if (!isGithubHostname(u.hostname)) return null
    const [owner, repo] = u.pathname.replace(/^\//, '').replace(/\.git$/, '').split('/')
    if (!owner || !repo) return null
    return { owner, repo, base: `https://github.com/${owner}/${repo}` }
  } catch {
    return null
  }
}

/** Single item in the readiness checklist. Each renders the same shell:
 *  status pill, title, two-line description, primary deep-link CTA, and
 *  a small "copy this YAML" affordance for the GitHub Actions / Vercel
 *  snippets so the user can paste straight into their repo without
 *  visiting a third tab. */
interface ChecklistItem {
  key: string
  title: string
  status: 'ready' | 'recommended' | 'optional'
  description: string
  ctaLabel: string
  ctaHref: string | null
  /** In-page target (element id) when the fix is on this page, not GitHub. */
  ctaAnchorId?: string
  snippetLanguage?: 'yaml' | 'json'
  snippet?: string
}

export function DeploymentReadinessCard({ projectId, githubAppInstalled, vercelProjectSlug, onAnchorJump }: Props) {
  // The integrations page already loads platform credentials, so this
  // card only needs the lightweight `repo_url` to build deep links.
  // We fetch the codebase stats endpoint (already populated for any
  // project with a connected repo) rather than threading a new prop
  // through useSetupStatus -- keeps the card self-sufficient and
  // friendly to drop-in usage elsewhere later.
  const [repoUrl, setRepoUrl] = useState<string | null>(null)
  const [branch, setBranch] = useState('main')
  useEffect(() => {
    if (!projectId) {
      setRepoUrl(null)
      setBranch('main')
      return
    }
    let cancelled = false
    void (async () => {
      const res = await apiFetch<CodebaseStatsLite>(
        `/v1/admin/projects/${projectId}/codebase/stats`,
      )
      if (cancelled) return
      if (res.ok && res.data) {
        setRepoUrl(res.data.repo_url ?? null)
        setBranch(res.data.default_branch?.trim() || 'main')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [projectId])

  const coords = useMemo(() => parseRepoUrl(repoUrl), [repoUrl])

  const items: ChecklistItem[] = useMemo(() => {
    if (!coords) {
      return [
        {
          key: 'connect-repo',
          title: 'Connect a GitHub repo first',
          status: 'recommended',
          description:
            'The Deployment Readiness checklist becomes actionable once your project is linked to a GitHub repo. Press the GitHub tile on this page to connect.',
          ctaLabel: 'Open GitHub settings',
          ctaHref: null,
          ctaAnchorId: 'platform-card-github',
        },
      ]
    }

    // A plain name stands as it is; YAML would read 1.0 or on as something else.
    const yamlBranch = /^[A-Za-z][\w./-]*$/.test(branch) && !/^(true|false|yes|no|on|off|null|y|n)$/i.test(branch) ? branch : JSON.stringify(branch)
    const protectionUrl = `${coords.base}/settings/branches`
    const rulesetUrl = `${coords.base}/settings/rules/new`
    const actionsUrl = `${coords.base}/settings/actions`
    const requiredChecksUrl = `${coords.base}/settings/branches`
    const vercelHref = vercelProjectSlug
      ? `https://vercel.com/${vercelProjectSlug}/settings/git`
      : `https://vercel.com/new/git/external?repository-url=${encodeURIComponent(coords.base)}`

    return [
      {
        key: 'branch-protection',
        title: `Protect \`${branch}\` from auto-merging fix PRs`,
        status: githubAppInstalled ? 'recommended' : 'optional',
        description:
          `Add a rule on \`${branch}\` that requires at least one reviewer and a passing CI check. Mushi Mushi opens PRs as drafts, but a protected base branch is the belt-and-suspenders that stops a fast-clicked merge.`,
        ctaLabel: 'Open branch protection settings',
        ctaHref: protectionUrl,
        snippetLanguage: 'yaml',
        snippet: [
          '# GitHub branch protection -- minimum rules for Mushi Mushi fix PRs',
          '# Repo Settings -> Branches -> Add rule (or use the new Rulesets API)',
          `branch_name_pattern: ${yamlBranch}`,
          'rules:',
          '  - require_pull_request_reviews:',
          '      required_approving_review_count: 1',
          '      dismiss_stale_reviews: true',
          '  - require_status_checks:',
          '      strict: true',
          '      contexts: [ "ci/build", "ci/test" ]',
          '  - require_linear_history: true',
          '  - block_force_pushes: true',
        ].join('\n'),
      },
      {
        key: 'ruleset-mushi-branches',
        title: 'Apply a ruleset to `mushi/fix-*` branches',
        status: 'recommended',
        description:
          'Optional: a ruleset that restricts who can push to the `mushi/fix-*` branch namespace prevents accidental direct commits on top of an in-flight auto-fix. Pairs nicely with required status checks.',
        ctaLabel: 'Create a new ruleset',
        ctaHref: rulesetUrl,
        snippetLanguage: 'json',
        snippet: JSON.stringify(
          {
            name: 'mushi/fix-* branches',
            target: 'branch',
            enforcement: 'active',
            conditions: { ref_name: { include: ['refs/heads/mushi/fix-*'] } },
            rules: [
              { type: 'pull_request', parameters: { required_approving_review_count: 1 } },
              { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'ci/build' }] } },
            ],
          },
          null,
          2,
        ),
      },
      {
        key: 'vercel-preview',
        title: 'Ship a Vercel preview on every fix PR',
        status: vercelProjectSlug ? 'ready' : 'recommended',
        description: vercelProjectSlug
          ? 'Connected -- each Mushi Mushi PR will get a unique preview URL that lands as a comment on the PR. Reviewers can click straight into the fix.'
          : 'Connect this repo to Vercel so each `mushi/fix-*` branch gets a preview deployment. Reviewers can verify the fix in a browser before approving.',
        ctaLabel: vercelProjectSlug ? 'Open Vercel git settings' : 'Connect to Vercel',
        ctaHref: vercelHref,
      },
      {
        key: 'gha-deploy',
        title: 'Let AWS / production deploys run only after checks pass',
        status: 'recommended',
        description:
          'If you deploy via GitHub Actions (AWS, GCP, Fly.io...), require the production-deploy workflow to depend on the unit-test + Mushi-PR-check job. The snippet below adds a `needs:` gate so a not-yet-reviewed fix can never trigger a deploy.',
        ctaLabel: 'Open Actions settings',
        ctaHref: actionsUrl,
        snippetLanguage: 'yaml',
        snippet: [
          '# .github/workflows/deploy.yml -- gate on the test job',
          'name: Deploy',
          'on:',
          '  push:',
          `    branches: [${yamlBranch}]`,
          'jobs:',
          '  test:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: actions/checkout@v4',
          '      - run: pnpm install && pnpm test',
          '  deploy:',
          '    needs: test       # <-- never deploys if tests fail',
          '    runs-on: ubuntu-latest',
          '    environment: production   # require manual approval in repo settings',
          '    steps:',
          '      - uses: actions/checkout@v4',
          '      - run: ./scripts/deploy.sh',
        ].join('\n'),
      },
      {
        key: 'required-checks',
        title: 'Require Mushi Mushi’s check to pass before merge',
        status: 'optional',
        description:
          'Advanced: add `mushi/triage` as a required status check so a merge can only happen once Mushi Mushi has classified the report and confirmed the fix relates to it. Useful for teams that want a paper trail on every change.',
        ctaLabel: 'Configure required checks',
        ctaHref: requiredChecksUrl,
      },
    ]
  }, [coords, branch, githubAppInstalled, vercelProjectSlug])

  return (
    <Card  className="p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-fg">Deployment readiness</h3>
          <HelpNote className="mt-0.5">
            What to enable on your repo so every Mushi Mushi fix PR is reviewed and
            shipped safely. Each item is opt-in — pick the ones that match your
            release process.
          </HelpNote>
        </div>
        {coords && (
          <Tooltip content={`Linked to ${coords.owner}/${coords.repo}`}>
            <span className="text-2xs text-fg-faint truncate max-w-56">
              {coords.owner}/{coords.repo}
            </span>
          </Tooltip>
        )}
      </div>

      <ul className="mt-3 space-y-2">
        {items.map((item) => (
          <ReadinessItem key={item.key} item={item} onAnchorJump={onAnchorJump} />
        ))}
      </ul>
    </Card>
  )
}

const STATUS_TONE: Record<ChecklistItem['status'], { dot: string; pill: string; label: string }> = {
  ready: {
    dot: 'bg-ok',
    pill: CHIP_TONE.ok,
    label: 'Ready',
  },
  recommended: {
    dot: 'bg-brand',
    pill: CHIP_TONE.brand,
    label: 'Recommended',
  },
  optional: {
    dot: 'bg-fg-faint',
    pill: CHIP_TONE.neutral,
    label: 'Optional',
  },
}

function ReadinessItem({ item, onAnchorJump }: { item: ChecklistItem; onAnchorJump?: (anchorId: string) => void }) {
  const tone = STATUS_TONE[item.status]
  return (
    <li className="rounded-sm border border-edge-subtle bg-surface-raised p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className={`inline-block w-1.5 h-1.5 rounded-full ${tone.dot}`} />
            <span className="text-sm font-medium text-fg">{item.title}</span>
            <Badge className={`text-2xs px-1.5 py-px rounded-sm ${tone.pill}`}>
              {tone.label}
            </Badge>
          </div>
          <p className="text-xs text-fg-muted mt-1 leading-relaxed">{item.description}</p>
        </div>
        {!item.ctaHref && item.ctaAnchorId && (
          <Btn kind="open"
            size="sm"
            variant="ghost"
            className="shrink-0"
            onClick={() => {
              if (onAnchorJump) {
                onAnchorJump(item.ctaAnchorId!)
                return
              }
              const el = document.getElementById(item.ctaAnchorId!)
              el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              el?.querySelector<HTMLElement>('button, a, input')?.focus({ preventScroll: true })
            }}
          >
            {item.ctaLabel}
          </Btn>
        )}
        {item.ctaHref && (
          <a
            href={item.ctaHref}
            target="_blank"
            rel="noopener noreferrer"
            className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 text-2xs font-medium rounded-sm ${CHIP_TONE.brand} hover:bg-brand/20`}
          >
            {item.ctaLabel} <span aria-hidden="true">↗</span>
          </a>
        )}
      </div>

      {item.snippet && (
        <details className="mt-2">
          <summary className="cursor-pointer text-2xs font-mono text-fg-muted hover:text-fg">
            Copy paste snippet
          </summary>
          <div className="mt-1 relative">
            <pre className="mushi-code-block mushi-code-body text-2xs font-mono border border-code-surface-border rounded-sm p-2 overflow-x-auto whitespace-pre">
              {item.snippet}
            </pre>
            {/* CopyButton shows "Copied" so the click has visible feedback. */}
            <CopyButton onCode value={item.snippet} label="Copy snippet" className="absolute top-1 right-1" />
          </div>
        </details>
      )}
    </li>
  )
}
