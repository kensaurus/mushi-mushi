/**
 * BYOK setup checklist for Claude Code Agent — workflow YAML copy + GitHub
 * secrets the operator configures in their own repo (never in mushi-mushi).
 */

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { Btn, DisclosurePanel, ErrorAlert } from '../ui'
import { IconExternalLink } from '../icons'
import { HelpNote } from '../ui/HelpNote'

interface SetupPayload {
  workflowYaml: string
  workflowPath: string
  githubSecrets: Array<{ name: string; description: string }>
  mushiSupabaseUrl: string
  serviceRoleHint: string
}

interface Props {
  /** Show only after Anthropic key is saved (health probe can run). */
  configured: boolean
  /** Saved Workflow event: the YAML is rendered for it, so reload when it changes. */
  workflowEvent?: string | null
}

export function ClaudeCodeSetupPanel({ configured, workflowEvent }: Props) {
  const [data, setData] = useState<SetupPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState<'yaml' | 'url' | null>(null)

  const load = useCallback(async () => {
    if (!configured) return
    setLoading(true)
    setError(null)
    const res = await apiFetch<SetupPayload>('/v1/admin/integrations/claude-code-agent/setup')
    setLoading(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'Could not load setup instructions')
      return
    }
    setData(res.data ?? null)
    // workflowEvent is a reload trigger: the server renders the YAML for it.
  }, [configured, workflowEvent])

  useEffect(() => {
    void load()
  }, [load])

  const copyText = async (text: string, kind: 'yaml' | 'url') => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(kind)
      setTimeout(() => setCopied(null), 2000)
    } catch {
      setError('Clipboard unavailable — select and copy manually')
    }
  }

  if (!configured) {
    return (
      <p className="text-2xs text-fg-faint border-t border-edge-subtle px-3 py-2">
        Save your Anthropic API key above, then add the workflow and GitHub secrets below.
      </p>
    )
  }

  if (loading && !data) {
    return (
      <p className="text-2xs text-fg-faint border-t border-edge-subtle px-3 py-2 animate-pulse">
        Loading setup instructions…
      </p>
    )
  }

  if (error && !data) {
    return (
      <div className="border-t border-edge-subtle px-3 py-2">
        <ErrorAlert message={error} onRetry={() => void load()} />
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="border-t border-edge-subtle px-3 py-3">
      <DisclosurePanel title="Repo setup">
        <div className="space-y-3">
          {/* Text walls round 3 regression: a required setup step, one visible line. */}
          <div className="flex items-center gap-1.5 text-xs text-fg-secondary">
            <span>Add this workflow file and these secrets to your own GitHub repo.</span>
            <HelpNote label="Where the keys live">Keys stay in your repo&apos;s secrets, never in the workflow file.</HelpNote>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-2xs font-mono text-fg-secondary">{data.workflowPath}</span>
              <Btn kind="bring" glyph="copy"
                size="sm"
                variant="ghost"
                onClick={() => void copyText(data.workflowYaml, 'yaml')}
                className="shrink-0"
              >
                {copied === 'yaml' ? 'Copied' : 'Copy workflow'}
              </Btn>
            </div>
            <pre className="mushi-code-block mushi-code-body max-h-40 overflow-auto rounded-sm border border-code-surface-border p-2 text-2xs font-mono">
              {data.workflowYaml.slice(0, 1200)}
              {data.workflowYaml.length > 1200 ? '\n…' : ''}
            </pre>
          </div>

          <div>
            <p className="text-2xs font-medium text-fg mb-1">GitHub Actions secrets (your repo)</p>
            <ul className="space-y-2">
              {data.githubSecrets.map((s) => (
                <li key={s.name} className="text-2xs">
                  <code className="font-mono text-brand">{s.name}</code>
                  <span className="text-fg-muted"> — {s.description}</span>
                </li>
              ))}
            </ul>
          </div>

          {data.mushiSupabaseUrl && (
            <div className="flex flex-wrap items-center gap-2 text-2xs">
              <span className="text-fg-muted">Where finished fixes report back (filled in for you):</span>
              <code className="font-mono text-fg-secondary truncate max-w-full">{data.mushiSupabaseUrl}</code>
              <Btn kind="bring" glyph="copy" size="sm" variant="ghost" onClick={() => void copyText(data.mushiSupabaseUrl, 'url')}>
                {copied === 'url' ? 'Copied' : 'Copy'}
              </Btn>
            </div>
          )}

          <p className="text-2xs text-fg-faint leading-snug">{data.serviceRoleHint}</p>

          <a
            href="https://docs.github.com/en/actions/security-for-github-actions/security-guides/using-secrets-in-github-actions"
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-2xs text-accent-foreground hover:text-accent"
          >
            GitHub secrets docs <IconExternalLink size={10} />
          </a>
        </div>
      </DisclosurePanel>
    </div>
  )
}
