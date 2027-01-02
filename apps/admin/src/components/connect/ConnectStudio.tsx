/**
 * FILE: apps/admin/src/components/connect/ConnectStudio.tsx
 * PURPOSE: "Pick your editor → connect in one click" for /connect.
 *
 * OVERVIEW:
 * - Shared ConnectLanePicker shell from @mushi-mushi/marketing-ui.
 * - Leads with three common editors and the MCP one-click (ADR 0069); the
 *   other editors sit behind "Other editors", the CLI and skills behind
 *   "Use the CLI or skills instead", the manual endpoint behind "Set it up by hand".
 * - Admin-specific lane bodies: ClientConnectButton mint, CLI steps, Skills copy.
 *
 * DEPENDENCIES:
 * - @mushi-mushi/marketing-ui (ConnectLanePicker, useConnectSelection)
 * - @mushi-mushi/mcp/clients, ClientConnectButton, admin ui primitives
 */

import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import type { McpClientDef } from '@mushi-mushi/mcp/clients'
import {
  ConnectLanePicker,
  useConnectSelection,
  renderConnectClientIcon,
  type ConnectLane,
} from '@mushi-mushi/marketing-ui'
import { ClientConnectButton } from '../ClientConnectButton'
import { CopyButton, SegmentedControl } from '../ui'
import { StatusPill } from '../signal/StatusMark'
import { BrandIcon, resolveBrand } from '../ui/BrandIcon'
import { LINK_ACCENT } from '../../lib/chipTone'
import { cliCommand } from '../../lib/cliSetupCommands'
import { IconTerminal } from '../icons'
import { RESOLVED_EXTERNAL_API_URL, RESOLVED_MCP_HTTP_URL, RESOLVED_MCP_OAUTH_URL } from '../../lib/env'
import { CONNECT_SKILLS } from '../../lib/public-copy-shared'

const ADMIN_STORAGE_KEY = 'mushi_selected_client'

/** The editors a builder most often uses lead the picker; the rest are one click away. */
const COMMON_CLIENTS: ReadonlySet<string> = new Set(['cursor', 'claude-code', 'vscode'])

const ALT_LANES: { id: Exclude<ConnectLane, 'mcp'>; label: string }[] = [
  { id: 'cli', label: 'CLI' },
  { id: 'skills', label: 'Skills' },
]

function CliCommandBlock({
  title,
  command,
}: {
  title: string
  command: string
}) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-fg">{title}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-edge-subtle bg-surface-raised px-2 py-1 font-mono text-xs text-fg-secondary">
          {command}
        </code>
        <CopyButton value={command} label="Copy" copiedLabel="Copied" size="sm" />
      </div>
    </div>
  )
}

function CliLane({ client }: { client: McpClientDef }) {
  const cliInstall = 'npm install -g @mushi-mushi/cli@latest'
  const cliLogin = cliCommand('mushi login')

  if (!client.cliIde) {
    const how = client.method === 'config-json' ? 'config' : 'button'
    return (
      <div className="space-y-4">
        <p className="text-xs text-fg-muted">
          Read and work with reports in the terminal. To connect this editor, use the {how} on this page.
        </p>
        <div className="space-y-3">
          <CliCommandBlock title="Install globally" command={cliInstall} />
          <CliCommandBlock title="Log in" command={cliLogin} />
        </div>
      </div>
    )
  }

  const cliSetup = cliCommand(`mushi setup --ide ${client.cliIde}`)

  return (
    <div className="space-y-4">
      <p className="text-xs text-fg-muted">
        Install the CLI, log in, then wire {client.label}. Copy each command into your terminal.
      </p>
      <div className="space-y-3">
        <CliCommandBlock title="Install globally" command={cliInstall} />
        <CliCommandBlock title="Log in" command={cliLogin} />
        <CliCommandBlock title={`Wire ${client.label}`} command={cliSetup} />
      </div>
    </div>
  )
}

function SkillsLane({ client }: { client: McpClientDef }) {
  const skillsCmd = 'npx skills add kensaurus/mushi-mushi'
  // Agent-install prompt (Sentry "Copy Prompt" pattern) — mirrors the public
  // /connect page so both onboarding surfaces lead with the zero-typing path.
  const agentPrompt =
    'Install the Mushi Mushi skills from github.com/kensaurus/mushi-mushi ' +
    '(`npx skills add kensaurus/mushi-mushi`), then run the mushi-setup skill to wire the ' +
    'Mushi Mushi SDK and MCP server into this app and send a test report to verify the connection.'

  return (
    <div className="space-y-4">
      <p className="text-xs text-fg-muted">{CONNECT_SKILLS.intro}</p>
      <div className="space-y-2">
        <p className="text-xs font-medium text-fg">Fastest: paste this prompt into {client.label}</p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-words rounded-md border border-edge-subtle bg-surface-raised px-2 py-1.5 font-mono text-xs text-fg-secondary">
            {agentPrompt}
          </code>
          <CopyButton value={agentPrompt} label="Copy" copiedLabel="Copied" size="sm" />
        </div>
        <p className="text-xs text-fg-muted">
          Your agent installs the skills, wires the SDK + MCP, and verifies with a test report.
        </p>
      </div>
      <div className="space-y-2">
        <p className="text-xs font-medium text-fg">Or install Mushi Mushi skills yourself</p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-words rounded-md border border-edge-subtle bg-surface-raised px-2 py-1.5 font-mono text-xs text-fg-secondary">
            {skillsCmd}
          </code>
          <CopyButton value={skillsCmd} label="Copy" copiedLabel="Copied" size="sm" />
        </div>
        <p className="text-xs text-fg-muted">
          {/* The names come from CONNECT_SKILLS.skillNames, which
              sync-skills --check holds to the repo's skills/ folder;
              workflow-fix-and-ship is not one of them (QA bug 267). */}
          Adds{' '}
          {CONNECT_SKILLS.skillNames.map((name, i, all) => (
            <Fragment key={name}>
              {i > 0 && (i === all.length - 1 ? ' and ' : ', ')}
              <code className="font-mono text-2xs">{name}</code>
            </Fragment>
          ))}{' '}
          to {client.label}.
        </p>
      </div>
      <div className="border-l-2 border-rule pl-3 text-xs text-fg-muted space-y-1">
        <p className="font-medium text-fg">{CONNECT_SKILLS.whatAreSkillsTitle}</p>
        <p>{CONNECT_SKILLS.whatAreSkillsBody}</p>
        <a
          href={CONNECT_SKILLS.learnMoreHref}
          target="_blank"
          rel="noopener noreferrer"
          className={`inline-block text-xs ${LINK_ACCENT}`}
        >
          {CONNECT_SKILLS.learnMoreLabel}
        </a>
      </div>
    </div>
  )
}

interface ConnectStudioProps {
  projectId?: string | null
  projectName?: string | null
  /**
   * An editor already connected (lib/connectEditor.ts): the picker folds to
   * "Connected ✓ · add another" until opened (owner, 2026-11-18).
   */
  connectedEditor?: { lastSeenAt: string | null } | null
}

const FOLD_TOGGLE =
  'inline-flex h-7 items-center rounded-sm border border-edge bg-surface-raised px-2 text-2xs font-semibold text-fg ' +
  'motion-safe:transition-transform motion-safe:duration-150 hover:-translate-y-px hover:border-accent hover:text-accent ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'

/** The question on the left, what to press on the right; under each other where there is no room. */
const PICKER_LAYOUT =
  'gap-5! [&_.mushi-connect-panel]:p-0! [&_.mushi-connect-section-label]:mb-2! [&_.mushi-connect-section-label]:text-sm! ' +
  '[&_.mushi-connect-section-label]:tracking-normal! [&_.mushi-connect-section-label]:text-fg! [&_.mushi-connect-section-label]:normal-case! ' +
  '@3xl:grid! @3xl:grid-cols-2 @3xl:gap-0! @3xl:[&>.mushi-connect-lanes]:border-l @3xl:[&>.mushi-connect-lanes]:border-rule @3xl:[&>.mushi-connect-lanes]:pl-6'

export function ConnectStudio({ projectId, projectName, connectedEditor }: ConnectStudioProps) {
  const [addingAnother, setAddingAnother] = useState(false)
  const [allClients, setAllClients] = useState(false)
  const [byHand, setByHand] = useState(false)
  const folded = Boolean(connectedEditor) && !addingAnother
  const {
    clients,
    selectedId,
    activeLane,
    setActiveLane,
    selectClient,
  } = useConnectSelection({ storageKey: ADMIN_STORAGE_KEY })

  const mayMakeKeys = mayManageActiveOrg(useEntitlements().projectRole)
  const effectiveProjectId = projectId ?? undefined
  const effectiveProjectName = projectName ?? 'My Project'
  // The picked editor always shows, even when it is not one of the three.
  const shownClients = allClients ? clients : clients.filter((c) => COMMON_CLIENTS.has(c.id) || c.id === selectedId)
  const otherCount = clients.length - clients.filter((c) => COMMON_CLIENTS.has(c.id)).length
  const altLane = activeLane === 'mcp' ? null : activeLane
  const selectedClient = clients.find((c) => c.id === selectedId) ?? clients[0]
  const clientIcon = (id: McpClientDef['id'], size: number) =>
    resolveBrand(id) ? <BrandIcon brand={id} size={size} decorative /> : renderConnectClientIcon(id, size)

  function renderLane(lane: ConnectLane, client: McpClientDef) {
    if (lane === 'cli') return <CliLane client={client} />
    if (lane === 'skills') return <SkillsLane client={client} />

    // Who may not make a key gets the way that works for them from ClientConnectButton: the line about
    // one press stood over no button (2026-12-30).
    const canInstall = Boolean(effectiveProjectId) && (mayMakeKeys || client.keyless === true || (client.oauthDefault === true && RESOLVED_MCP_OAUTH_URL !== RESOLVED_MCP_HTTP_URL))
    return (
      <div className="space-y-3">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 shrink-0" aria-hidden="true">{clientIcon(client.id, 28)}</span>
          <div className="min-w-0">
            <p className="text-base font-semibold text-fg">Connect {client.label}</p>
            {canInstall ? (
              <p className="text-sm text-fg-secondary">
                {client.method === 'deeplink' ? `${client.label} opens and asks you to install. Nothing to copy.` : client.description}
              </p>
            ) : null}
          </div>
        </div>

        {effectiveProjectId ? (
          <ClientConnectButton
            client={client}
            projectId={effectiveProjectId}
            projectName={effectiveProjectName}
            endpoint={RESOLVED_EXTERNAL_API_URL}
            mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
            variant="primary"
            size="md"
            accessChoice
            mayMakeKey={mayMakeKeys}
          />
        ) : (
          <div className="border-l-2 border-rule pl-3 text-xs text-fg-muted">
            Pick an app above to make a key and install.
          </div>
        )}

        <button
          type="button"
          className={FOLD_TOGGLE}
          aria-expanded={byHand}
          aria-controls="connect-mcp-by-hand"
          onClick={() => setByHand((v) => !v)}
        >
          {byHand ? 'Hide the manual setup' : 'Set it up by hand'}
        </button>
        {byHand && (
        <div id="connect-mcp-by-hand" className="border-l-2 border-rule pl-3">
          {client.method === 'deeplink' ? <p className="mb-2 text-sm text-fg-secondary">{client.description}</p> : null}
          <p className="text-xs font-medium text-fg-muted mb-1">MCP endpoint for OAuth sign-in (manual setup)</p>
          <div className="flex items-center gap-2">
            {/* One line that scrolls: wrapping broke the URL at its hyphen ("mushi-/mushi") on a phone. */}
            <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-2xs text-fg-secondary">
              {RESOLVED_MCP_OAUTH_URL}
            </code>
            <CopyButton value={RESOLVED_MCP_OAUTH_URL} label="Copy endpoint" copiedLabel="Copied" size="sm" />
          </div>
          {RESOLVED_MCP_OAUTH_URL === RESOLVED_MCP_HTTP_URL ? (
            <p className="mt-1 text-xs text-fg-faint">
              Send an X-Mushi-Api-Key header, or for Claude Code sign-in add{' '}
              <code className="font-mono">oauth.authServerMetadataUrl</code> ={' '}
              <code className="font-mono break-all">{RESOLVED_MCP_HTTP_URL}/.well-known/oauth-authorization-server</code>.
            </p>
          ) : null}
          <Link to="/mcp" className={`mt-1 inline-flex items-center gap-1 text-2xs ${LINK_ACCENT}`}>
            <IconTerminal size={12} aria-hidden />
            All MCP options →
          </Link>
        </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {connectedEditor && (
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1"
          data-testid="connect-editor-connected"
        >
          <StatusPill status="passed" label="Editor connected" />
          <button
            type="button"
            className={`${FOLD_TOGGLE} ml-auto`}
            aria-expanded={!folded}
            aria-controls="connect-client-picker"
            onClick={() => setAddingAnother((v) => !v)}
          >
            {folded ? 'Add another editor' : 'Hide the editor list'}
          </button>
        </div>
      )}
      {!folded && (
        // No box: the step it opens in is the frame.
        <div id="connect-client-picker" className="@container">
          <ConnectLanePicker
            bordered={false}
            className={PICKER_LAYOUT}
            surface="operator"
            clientSectionLabel="Your editor"
            clients={shownClients}
            selectedId={selectedId}
            onSelectClient={selectClient}
            activeLane="mcp"
            onLaneChange={setActiveLane}
            lanes={['mcp']}
            afterClients={
              otherCount > 0 ? (
                <button
                  type="button"
                  className={`${FOLD_TOGGLE} mt-2`}
                  aria-expanded={allClients}
                  onClick={() => setAllClients((v) => !v)}
                  data-testid="connect-other-editors"
                >
                  {allClients ? 'Fewer editors ▴' : `Other editors (${otherCount}) ▾`}
                </button>
              ) : null
            }
            renderLane={renderLane}
            renderClientIcon={(id) => clientIcon(id, 16)}
          />
          {/* MCP is the one-click path; the CLI and skills are the same setup another way. */}
          <div className="mt-4 space-y-3">
            <button
              type="button"
              className={FOLD_TOGGLE}
              aria-expanded={altLane !== null}
              aria-controls="connect-alt-lanes"
              onClick={() => setActiveLane(altLane ? 'mcp' : 'cli')}
              data-testid="connect-alt-lanes-toggle"
            >
              {altLane ? 'Hide the CLI and skills' : 'Use the CLI or skills instead'}
            </button>
            {altLane && selectedClient && (
              <div id="connect-alt-lanes" className="space-y-3">
                <SegmentedControl
                  value={altLane}
                  options={ALT_LANES}
                  onChange={setActiveLane}
                  ariaLabel="Setup method"
                  size="sm"
                />
                {renderLane(altLane, selectedClient)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
