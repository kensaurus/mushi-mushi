/**
 * FILE: apps/admin/src/components/ops/SlackBotCard.tsx
 * PURPOSE: Settings → General → "Team Slack bot" (docs/execplans/ops-hub-slack.md §5): the
 *          team's own Slack app for the Ops hub. Owners and admins save the
 *          bot token and signing secret (write-only: the server keeps them in
 *          Vault and only ever says "saved"), the #payments / #releases /
 *          #alerts channel ids with a "Post a test" each, and the slash
 *          command name. Shows the two Request URLs to paste into Slack.
 *          Below: the Alert rules (OpsAlertRules.tsx, ADR 0120).
 *
 * Data: GET / PUT /v1/admin/ops/slack-settings?org=
 *       POST /v1/admin/ops/slack-settings/test?org=&category=
 */

import { useState } from 'react'
import { Btn, Callout, Card, CopyButton, Input, SecretInput, Toggle, Badge } from '../ui'
import { useActiveOrgId } from '../OrgSwitcher'
import { usePageData } from '../../lib/usePageData'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { docsUrl } from '../../lib/docsUrl'
import { LINK_ACCENT } from '../../lib/chipTone'
import type { OpsCategory, OpsSlackSettings } from '../../lib/opsTypes'
import { OpsAlertRules } from './OpsAlertRules'
import { SettingsList, SettingsRow, SettingValue } from '../settings/SettingsRow'
import { Sign } from '../signal/Sign'

const CATEGORIES: ReadonlyArray<{ id: OpsCategory; label: string; example: string }> = [
  { id: 'payments', label: '#payments', example: 'money in and out' },
  { id: 'releases', label: '#releases', example: 'every production deploy' },
  { id: 'alerts', label: '#alerts', example: 'what broke, and when it is fixed' },
]

/** @internal Exported for tests. One status line with a shape: ● on, ▲ needs something, ○ off. */
export function slackBotStatus(s: OpsSlackSettings): { glyph: string; label: string; tone: 'ok' | 'warn' | 'neutral' } {
  const channels = CATEGORIES.filter((c) => s.channels[c.id]).length
  if (!s.botToken && !Object.values(s.webhooks).some(Boolean)) return { glyph: '○', label: 'Not connected', tone: 'neutral' }
  if (!s.signingSecret) return { glyph: '▲', label: 'Needs the signing secret for buttons and commands', tone: 'warn' }
  if (channels === 0) return { glyph: '▲', label: 'Needs at least one channel', tone: 'warn' }
  if (!s.enabled) return { glyph: '○', label: 'Saved, switched off', tone: 'neutral' }
  // Says what it covers: beside the app's bug alerts ("Not connected"), a bare "On" read as the
  // same Slack contradicting itself (scorecard 2026-12-02).
  return { glyph: '●', label: `On for every app · ${channels} of 3 team channels`, tone: 'ok' }
}

export function SlackBotCard({ id }: { id?: string }) {
  const orgId = useActiveOrgId()
  const toast = useToast()
  const path = orgId ? `/v1/admin/ops/slack-settings?org=${encodeURIComponent(orgId)}` : null
  const { data, error, errorMessage, errorCode, reload } = usePageData<OpsSlackSettings>(path, { scope: 'enumeration' })
  const [botToken, setBotToken] = useState('')
  const [signingSecret, setSigningSecret] = useState('')
  const [channels, setChannels] = useState<Partial<Record<OpsCategory, string>>>({})
  const [command, setCommand] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<OpsCategory | null>(null)
  const [results, setResults] = useState<Partial<Record<OpsCategory, { ok: boolean; error?: string }>>>({})

  if (!orgId) return null
  if (errorCode === 'MIGRATION_PENDING') {
    return (
      <Card id={id} className="scroll-mt-6 p-4" data-testid="ops-slack-bot">
        <h2 className="section-title">Slack bot</h2>
        <p className="text-xs text-fg-muted">Not ready on this server yet. Ask whoever runs it to install the newest update.</p>
      </Card>
    )
  }
  if (error && !data) {
    return (
      <Card id={id} className="scroll-mt-6 p-4" data-testid="ops-slack-bot">
        <h2 className="section-title">Slack bot</h2>
        <Callout tone="danger" label="Could not load">{errorMessage ?? error}</Callout>
      </Card>
    )
  }
  if (!data) return null

  const status = slackBotStatus(data)
  const disabled = !data.canEdit || saving

  async function save(patch: Record<string, unknown>) {
    if (!path) return
    setSaving(true)
    const res = await apiFetchMutate<OpsSlackSettings>(path, { method: 'PUT', scope: 'enumeration', body: JSON.stringify(patch), headers: { 'Content-Type': 'application/json' } })
    setSaving(false)
    if (!res.ok) {
      toast.error('Slack bot not saved', res.error?.message)
      return
    }
    setBotToken('')
    setSigningSecret('')
    setChannels({})
    setCommand(null)
    toast.success('Slack bot saved')
    reload()
  }

  function saveForm() {
    const patch: Record<string, unknown> = {}
    if (botToken.trim()) patch.botToken = botToken.trim()
    if (signingSecret.trim()) patch.signingSecret = signingSecret.trim()
    const ch: Record<string, string | null> = {}
    for (const c of CATEGORIES) {
      const v = channels[c.id]
      if (v !== undefined) ch[c.id] = v.trim() ? v.trim().toUpperCase() : null
    }
    if (Object.keys(ch).length) patch.channels = ch
    if (command !== null && command.trim()) patch.command = command.trim().toLowerCase()
    if (Object.keys(patch).length === 0) {
      toast.info('Nothing to save', 'Type a new value first.')
      return
    }
    void save(patch)
  }

  async function test(category: OpsCategory) {
    if (!orgId) return
    setTesting(category)
    const res = await apiFetchMutate<{ results: Array<{ category: OpsCategory; ok: boolean; error?: string }> }>(
      `/v1/admin/ops/slack-settings/test?org=${encodeURIComponent(orgId)}&category=${category}`,
      { method: 'POST', scope: 'enumeration' },
    )
    setTesting(null)
    const r = res.ok ? res.data?.results.find((x) => x.category === category) : null
    setResults((cur) => ({ ...cur, [category]: r ? { ok: r.ok, error: r.error } : { ok: false, error: res.error?.message ?? 'failed' } }))
  }

  return (
    <div className="space-y-4" data-testid="ops-slack-bot">
      <SettingsList
        id={id}
        title="Team Slack bot"
        description={data.canEdit ? <>One bot for every app</> : <>Only team owners and admins can change the Slack bot.</>}
        action={
          <Badge tone={status.tone} data-testid="ops-slack-status" icon={status.glyph}>
            {status.label}
          </Badge>
        }
      >
        <SettingsRow
          title="Your Slack app"
          tag="Posts, replies in threads, answers a command"
          purpose="Your team's own Slack app posts every app's payments, releases and alerts, replies in threads, and answers a slash command. Each app's bug reports go to its own channel, set in Integrations."
          note={
            <a href={docsUrl('/integrations/ops-hub#slack-bot')} target="_blank" rel="noopener noreferrer" className={`font-medium ${LINK_ACCENT}`}>
              How to set it up ↗
            </a>
          }
          below={
            // The raw function addresses are setup detail, behind "Developer details" (live walk 2026-12-01).
            data.requestUrls ? (
              <details className="space-y-1" data-testid="ops-slack-developer-details">
                <summary className="cursor-pointer text-sm text-fg-secondary select-none">
                  Developer details: the two addresses to paste into your Slack app
                </summary>
                {(
                  [
                    ['Slash command Request URL', data.requestUrls.commands],
                    ['Interactivity Request URL', data.requestUrls.interactions],
                  ] as const
                ).map(([label, url]) => (
                  <div key={label} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="w-full shrink-0 text-fg-secondary sm:w-48">{label}</span>
                    {/* One line that scrolls in its own box: break-all wrapped it about 10 characters a line
                        at 390 (round 3). The copy button beside it copies the whole URL. */}
                    <code className="min-w-0 flex-1 overflow-x-auto text-2xs whitespace-nowrap text-fg" title={url}>
                      {url}
                    </code>
                    <CopyButton value={url} size="sm" label={`Copy ${label}`} />
                  </div>
                ))}
              </details>
            ) : undefined
          }
        >
          {data.canEdit ? (
            <>
              <SecretInput
                label={`Bot token${data.botToken ? ' (saved)' : ''}`}
                placeholder={data.botToken ? 'Saved. Type to replace it' : 'xoxb-…'}
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                disabled={disabled}
              />
              {/* The workspace id is setup detail: behind a copy button, not row text (scorecard 2026-12-02). */}
              {data.teamId && (
                <p className="flex items-center gap-1 text-2xs text-fg-secondary" data-testid="ops-slack-workspace">
                  Installed in your Slack workspace
                  <CopyButton value={data.teamId} size="sm" label="Copy Slack workspace id" />
                </p>
              )}
              <SecretInput
                label={`Signing secret${data.signingSecret ? ' (saved)' : ''}`}
                placeholder={data.signingSecret ? 'Saved. Type to replace it' : 'Basic Information → Signing Secret'}
                value={signingSecret}
                onChange={(e) => setSigningSecret(e.target.value)}
                disabled={disabled}
              />
            </>
          ) : (
            // Who may not change it reads what is there (ADR 0147: no dead buttons).
            <p className="text-sm text-fg lg:text-right">
              Bot token {data.botToken ? 'saved' : 'not saved'}, signing secret {data.signingSecret ? 'saved' : 'not saved'}
            </p>
          )}
        </SettingsRow>
        {CATEGORIES.map((c) => {
          const r = results[c.id]
          return (
            <SettingsRow
              key={c.id}
              title={c.label}
              purpose={c.example.replace(/^./, (x) => x.toUpperCase())}
              action={
                <>
                  {r && (
                    <span className={`text-sm font-medium ${r.ok ? 'text-ok-foreground' : 'text-danger-foreground'}`} title={r.error}>
                      <Sign char={r.ok ? '✓' : '✕'} className="mr-1" />{r.ok ? 'Posted' : (r.error ?? 'failed')}
                    </span>
                  )}
                  {data.canEdit ? (
                    <>
                      <Btn kind="send" size="sm" variant="ghost" onClick={() => void test(c.id)} loading={testing === c.id} disabled={!data.channels[c.id] && !data.webhooks[c.id]} title={`Post a test message to ${c.label}`}>
                        Post a test
                      </Btn>
                      <Input
                        aria-label={`${c.label} channel id`}
                        containerClassName="w-48"
                        placeholder={data.channels[c.id] ?? 'C0123ABCD'}
                        value={channels[c.id] ?? data.channels[c.id] ?? ''}
                        onChange={(e) => setChannels((cur) => ({ ...cur, [c.id]: e.target.value }))}
                        disabled={disabled}
                      />
                    </>
                  ) : (
                    <SettingValue>{data.channels[c.id] ? <code>{data.channels[c.id]}</code> : 'Not set'}</SettingValue>
                  )}
                </>
              }
            />
          )
        })}
        <SettingsRow
          title="Slash command"
          purpose="What people type in Slack to ask it."
          action={!data.canEdit ? <SettingValue><code>{data.command}</code></SettingValue> : <Input aria-label="Slash command" containerClassName="w-48" value={command ?? data.command} onChange={(e) => setCommand(e.target.value)} disabled={disabled} />}
        />
        <SettingsRow
          title="Post to Slack"
          purpose="Off keeps the setup and posts nothing."
          action={!data.canEdit ? <SettingValue>{data.enabled ? 'On' : 'Off'}</SettingValue> : <Toggle ariaLabel="Post to Slack" label={data.enabled ? 'On' : 'Off'} checked={data.enabled} onChange={(on) => void save({ enabled: on })} disabled={disabled} />}
        />
        {data.canEdit ? (
          <div className="flex justify-end py-3">
            <Btn kind="save" size="sm" onClick={saveForm} loading={saving} disabled={disabled}>
              Save
            </Btn>
          </div>
        ) : null}
      </SettingsList>

      {/* ADR 0120: what reaches Slack and when; keyed so a reload resets the draft. */}
      {data.rules && path && (
        <OpsAlertRules key={JSON.stringify(data.rules)} rules={data.rules} orgId={orgId} canEdit={data.canEdit} onSaved={reload} />
      )}
    </div>
  )
}
