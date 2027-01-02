/** Public Connect landing — client picker + install lanes. */

'use client'

import { Fragment, useState } from 'react'
import { CONNECT_MORE, CONNECT_SKILLS } from '@/lib/public-copy'
import { MUSHI_CANONICAL_URLS } from '@mushi-mushi/brand'
import {
  MCP_CLIENTS,
  MCP_OAUTH_CLIENT_IDS,
  buildOAuthInstall,
  type McpBuildResult,
  type McpClientDef,
  type McpBuildInput,
  type McpOAuthClientId,
} from '@mushi-mushi/mcp/clients'
import { TOOL_CATALOG, TDD_TOOL_CATALOG, CODEBASE_TOOL_CATALOG } from '@mushi-mushi/mcp/catalog'
import {
  ConnectLanePicker,
  KENSAURUS_FAMILY,
  useConnectSelection,
  renderConnectClientIcon,
  type ConnectLane,
} from '@mushi-mushi/marketing-ui'

// Derived from the canonical catalog (not hand-typed) so this stat can never
// drift from what's actually callable — see packages/mcp/src/catalog.ts.
const MCP_TOOL_COUNT = TOOL_CATALOG.length + TDD_TOOL_CATALOG.length + CODEBASE_TOOL_CATALOG.length

const CONSOLE_CONNECT_URL = 'https://mushi.kensaur.us/connect'
/** For visitors with no account; `src` is read by the console's signup attribution. */
const SIGNUP_URL = 'https://mushi.kensaur.us/signup?src=docs.connect'
const MORE_TOOLS = CONNECT_MORE.appIds.flatMap((id) => KENSAURUS_FAMILY.related.filter((app) => app.id === id))
const PLACEHOLDER_KEY = '<your-mushi-api-key>'
const PLACEHOLDER_ENDPOINT = 'https://YOUR-PROJECT.supabase.co/functions/v1/api'
const PLACEHOLDER_MCP_HTTP = 'https://YOUR-PROJECT.supabase.co/functions/v1/mcp'
const PLACEHOLDER_PROJECT_NAME = 'my-app'
const PUBLIC_STORAGE_KEY = 'mushi_selected_client_public'

const PLACEHOLDER_INPUT: McpBuildInput = {
  projectName: PLACEHOLDER_PROJECT_NAME,
  apiKey: PLACEHOLDER_KEY,
  endpoint: PLACEHOLDER_ENDPOINT,
  mcpHttpUrl: PLACEHOLDER_MCP_HTTP,
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)

  function copy() {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        {label ? <span className="text-xs text-[var(--mushi-ink-muted)]">{label}</span> : <span />}
        <button
          type="button"
          onClick={copy}
          className="mushi-connect-copy-btn"
          aria-label={copied ? 'Copied to clipboard' : `Copy ${label || 'command'} to clipboard`}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="mushi-connect-code-block">{text}</pre>
    </div>
  )
}

function isOAuthClient(id: string): id is McpOAuthClientId {
  return (MCP_OAUTH_CLIENT_IDS as readonly string[]).includes(id)
}

function McpLane({ client }: { client: McpClientDef }) {
  // Clients that speak remote MCP get the URL-only install,
  // so their OAuth sign-in runs on first use (a static key header turns it
  // off). Keyless clients (Claude, Lovable) build a URL with no key at all;
  // stdio-only clients (Cline, Claude Desktop local, Zed) still need a key.
  const oauth = isOAuthClient(client.id)
  let result: McpBuildResult
  try {
    result = oauth
      ? buildOAuthInstall(client.id as McpOAuthClientId, { mcpOAuthUrl: MUSHI_CANONICAL_URLS.hostedMcp })
      : client.build(PLACEHOLDER_INPUT)
  } catch {
    return <p className="text-sm text-[var(--mushi-vermillion)]">Failed to build config for this client.</p>
  }

  return (
    <div className="space-y-4">
      {oauth ? (
        <div className="mushi-connect-callout">
          <strong>No keys to paste.</strong> This installs only the Mushi Mushi URL. The first time{' '}
          {client.label} uses it, your browser opens the Mushi Mushi sign-in; approve all your apps or pick
          some, and a revocable key is made for you. Revoke it any time under Editor agents in the console.{' '}
          No account yet?{' '}
          <a href={SIGNUP_URL} className="font-medium underline [@media(hover:hover)]:hover:opacity-80">
            Create a free one
          </a>
          .
        </div>
      ) : (
        <div className="mushi-connect-callout">
          <strong>{client.label} needs a key.</strong> It runs Mushi Mushi as a local process, which has no
          browser sign-in. Replace{' '}
          <code className="rounded bg-[var(--mushi-paper)] px-1 font-mono text-xs">{PLACEHOLDER_KEY}</code>{' '}
          with your real key, or{' '}
          <a href={CONSOLE_CONNECT_URL} className="font-medium underline [@media(hover:hover)]:hover:opacity-80">
            sign in to auto-fill &amp; one-click install →
          </a>
        </div>
      )}

      <p className="text-sm text-[var(--mushi-ink-muted)]">
        <strong className="text-[var(--mushi-ink)]">{client.description}</strong>
        {' '}
        {result.kind === 'deeplink' && '— click to open your IDE install dialog.'}
        {result.kind === 'config' && `— copy into ${result.filePath}`}
        {result.kind === 'command' && '— run in your terminal.'}
        {result.kind === 'remote-url' && '— use in any MCP-compatible client.'}
      </p>

      {result.kind === 'deeplink' && (
        <div className="space-y-3">
          <a href={result.url} className="mushi-connect-primary-btn">
            Open {client.label} install dialog ↗
          </a>
          <p className="text-xs text-[var(--mushi-ink-muted)]">
            {oauth
              ? 'Installs the hosted Mushi Mushi URL. Sign-in runs in your browser the first time the editor calls it.'
              : 'This deeplink uses a placeholder key. Sign in to inject your real key automatically.'}
          </p>
          <details className="group">
            <summary className="cursor-pointer text-xs text-[var(--mushi-ink-muted)] hover:text-[var(--mushi-ink)]">
              Show raw deeplink URL
            </summary>
            <div className="mt-2">
              <CopyBlock label="Deeplink URL" text={result.url} />
            </div>
          </details>
        </div>
      )}

      {result.kind === 'config' && (
        <CopyBlock label={`Paste into ${result.filePath}`} text={result.json} />
      )}

      {result.kind === 'command' && (
        <CopyBlock label="Run in terminal" text={result.text} />
      )}

      {result.kind === 'remote-url' && (
        <div className="space-y-3">
          <CopyBlock label="MCP endpoint URL" text={result.url} />
          {result.steps && result.steps.length > 0 && (
            <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--mushi-ink-muted)]">
              {result.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}
          {result.headerSnippet ? (
            <CopyBlock label="Required headers" text={result.headerSnippet} />
          ) : (
            <p className="text-xs text-[var(--mushi-ink-muted)]">
              No headers: your client signs in with OAuth the first time it connects.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function CliLane({ client }: { client: McpClientDef }) {
  const cliInstall = 'npm install -g @mushi-mushi/cli@latest'
  const cliLogin = 'mushi login'
  const cliSetup = client.cliIde ? `mushi setup --ide ${client.cliIde}` : null
  const how =
    client.method === 'config-json' ? 'config' : client.method === 'remote-url' ? 'address' : 'button'

  return (
    <div className="space-y-5">
      <p className="text-sm text-[var(--mushi-ink-muted)]">
        {cliSetup
          ? 'Install the Mushi Mushi CLI once, log in, and wire any supported IDE in seconds.'
          : `Read and work with reports in the terminal. To connect this editor, use the ${how} on this page.`}
      </p>
      <ol className="space-y-4">
        {[
          { step: 1, label: 'Install globally', cmd: cliInstall },
          { step: 2, label: 'Log in', cmd: cliLogin },
          ...(cliSetup ? [{ step: 3, label: `Wire ${client.label}`, cmd: cliSetup }] : []),
        ].map(({ step, label, cmd }) => (
          <li key={step} className="flex items-start gap-3">
            <span className="mushi-connect-step-badge">{step}</span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-sm font-medium text-[var(--mushi-ink)]">{label}</p>
              <CopyBlock label="" text={cmd} />
            </div>
          </li>
        ))}
      </ol>
      <p className="text-xs text-[var(--mushi-ink-muted)]">
        Also available: <code className="font-mono">mushi doctor</code>{' · '}
        <code className="font-mono">mushi qa stories</code>{' · '}
        <code className="font-mono">mushi upgrade</code>
      </p>
    </div>
  )
}

function SkillsLane({ client }: { client: McpClientDef }) {
  const skillsCmd = 'npx skills add kensaurus/mushi-mushi'
  // Agent-install prompt (Sentry "Copy Prompt" / Langfuse "Agentic
  // installation" pattern): mushi's audience works in an AI editor, so the
  // zero-typing path is a prompt the agent executes, not a command the human
  // runs.
  const agentPrompt =
    'Install the Mushi Mushi skills from github.com/kensaurus/mushi-mushi ' +
    '(`npx skills add kensaurus/mushi-mushi`), then run the mushi-setup skill to wire the ' +
    'Mushi Mushi SDK and MCP server into this app and send a test report to verify the connection.'

  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--mushi-ink-muted)]">
        {CONNECT_SKILLS.intro}
      </p>
      <div className="space-y-2">
        <p className="text-sm font-medium text-[var(--mushi-ink)]">
          Fastest: paste this prompt into {client.label}
        </p>
        <CopyBlock label="" text={agentPrompt} />
        <p className="text-xs text-[var(--mushi-ink-muted)]">
          Your agent installs the skills, wires the SDK and MCP, and checks the setup with a test report. Review what it changes.
        </p>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium text-[var(--mushi-ink)]">
          Or install the skills yourself
        </p>
        <CopyBlock label="" text={skillsCmd} />
        <p className="text-xs text-[var(--mushi-ink-muted)]">
          Adds{' '}
          {CONNECT_SKILLS.skillNames.map((name, i, all) => (
            <Fragment key={name}>
              {i > 0 && (i === all.length - 1 ? ' and ' : ', ')}
              <code className="font-mono text-xs">{name}</code>
            </Fragment>
          ))}
          .
        </p>
      </div>
      <div className="rounded-md border border-[var(--mushi-rule)] bg-[var(--mushi-paper-wash)] p-4">
        <p className="mb-1 text-sm font-semibold text-[var(--mushi-ink)]">{CONNECT_SKILLS.whatAreSkillsTitle}</p>
        <p className="text-sm text-[var(--mushi-ink-muted)]">
          {CONNECT_SKILLS.whatAreSkillsBody}
        </p>
        <a
          href={CONNECT_SKILLS.learnMoreHref}
          className="mt-2 inline-block text-sm font-medium text-[var(--mushi-vermillion)] hover:underline"
        >
          {CONNECT_SKILLS.learnMoreLabel}
        </a>
      </div>
    </div>
  )
}

export default function ConnectPage() {
  const {
    clients,
    selectedId,
    activeLane,
    setActiveLane,
    selectClient,
  } = useConnectSelection({ storageKey: PUBLIC_STORAGE_KEY })

  function renderLane(lane: ConnectLane, client: McpClientDef) {
    if (lane === 'cli') return <CliLane client={client} />
    if (lane === 'skills') return <SkillsLane client={client} />
    return <McpLane client={client} />
  }

  return (
    <div className="min-h-screen bg-mushi-paper">
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <header className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-[var(--mushi-ink)] sm:text-4xl">
            Connect your AI code editor
          </h1>
          <p className="mt-2 text-sm text-[var(--mushi-ink-muted)]">
            For Cursor, Claude Code, VS Code and other editors.{' '}
            <strong className="font-medium text-[var(--mushi-ink)]">Using Lovable or Bolt? You don’t need this page.</strong>{' '}
            <a
              href="https://kensaur.us/mushi-mushi/docs/quickstart/lovable-bolt"
              className="underline decoration-[var(--mushi-rule)] underline-offset-2 hover:text-[var(--mushi-ink)]"
            >
              Add Mushi Mushi with one prompt instead
            </a>
            . Asking from Claude on the web, Desktop or mobile?{' '}
            <a
              href="https://kensaur.us/mushi-mushi/docs/quickstart/claude"
              className="underline decoration-[var(--mushi-rule)] underline-offset-2 hover:text-[var(--mushi-ink)]"
            >
              Add it as a Claude connector
            </a>
            .
          </p>
          <p className="mt-2 text-base text-[var(--mushi-ink-muted)]">
            Pick your editor. Most install in one click and sign in through your browser, with no key to paste.
          </p>
          <p className="mt-3 text-xs text-[var(--mushi-ink-muted)]">
            {MCP_CLIENTS.length} clients · {MCP_TOOL_COUNT} MCP tools
            {' · '}
            <a href={CONSOLE_CONNECT_URL} className="underline decoration-[var(--mushi-rule)] underline-offset-2 hover:text-[var(--mushi-ink)]">
              Sign in to get a key
            </a>
            {' · '}
            <a
              href="https://kensaur.us/mushi-mushi/docs/quickstart/mcp"
              className="underline decoration-[var(--mushi-rule)] underline-offset-2 hover:text-[var(--mushi-ink)]"
            >
              MCP docs
            </a>
          </p>
        </header>

        <ConnectLanePicker
          clients={clients}
          selectedId={selectedId}
          onSelectClient={selectClient}
          activeLane={activeLane}
          onLaneChange={setActiveLane}
          renderLane={renderLane}
          renderClientIcon={(id) => renderConnectClientIcon(id, 16)}
        />

        <section aria-labelledby="connect-more" className="mt-12 border-t border-[var(--mushi-rule)] pt-6">
          <h2 id="connect-more" className="text-base font-semibold text-[var(--mushi-ink)]">
            {CONNECT_MORE.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--mushi-ink-muted)]">{CONNECT_MORE.body}</p>
          <ul className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {MORE_TOOLS.map((app) => (
              <li key={app.id} className="text-sm text-[var(--mushi-ink-muted)]">
                <a
                  href={app.href}
                  className="inline-block py-1 font-medium text-[var(--mushi-ink)] underline decoration-[var(--mushi-rule)] underline-offset-2 hover:decoration-[var(--mushi-ink)]"
                >
                  {app.name.en}
                </a>
                <p>{app.tagline.en}.</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
