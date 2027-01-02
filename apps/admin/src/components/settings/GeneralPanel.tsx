/**
 * FILE: apps/admin/src/components/settings/GeneralPanel.tsx
 * PURPOSE: Settings → General. Your app's web address and bug alerts (the Slack channel) lead, then
 *          what the page passes in (fixes, spend limits); the rest sits in one "Advanced" group that
 *          is closed until asked, opens by itself when a link points into it or the saved branch
 *          pattern is refused (ADR 0069). One panel per topic:
 *            Your app         its web address (Screens checks it; live walk 2026-12-01), Slack alerts
 *          Advanced:
 *            Connections      the older Slack webhook, Sentry, the Supabase project (read-only)
 *            Bug sorting      triage model, confidence, grouping, fix branches
 *            Daily limits     crawl pages / runs, test generations
 *            Feedback widget  "Bug reports by Mushi" line
 *          Loads + saves `/v1/admin/settings`; secrets come back masked with
 *          a `<column>_set` flag and are never sent back. The Slack row's
 *          "can send" state also reads `slackCanPost` from settings stats
 *          (passed in) plus the row's own channel, webhook, and bot flags.
 *          Who may not change these reads them in words instead (GeneralReadout.tsx).
 */

import { useMemo, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Btn, Input, SecretInput, SelectField, Checkbox, ResultChip } from '../ui'
import { PageLoadError } from '../PageLoadError'
import { ClaudeModelSelect } from './ClaudeModelSelect'
import { GENERAL_DEFAULTS } from './generalDefaults'
import { GeneralReadout } from './GeneralReadout'
import { CloseAccountCard } from './CloseAccountCard'
import { SETTINGS_SECTION_IDS } from '../../lib/settingsTabs'
import { SettingDefaultActions } from './SettingDefaultActions'
import { effectiveModelId } from '../../lib/claudeModels'
import { PanelSkeleton } from '../skeletons/PanelSkeleton'
import { ConfigHelp } from '../ConfigHelp'
import {
  fixBranchExample,
  fixBranchTemplate,
  httpsUrl,
  slackWebhookUrl,
  sentryDsn,
  supabaseProjectRef,
  token,
  SHORT_FIX_BRANCH_TEMPLATE,
} from '../../lib/validators'
import { LINK_ACCENT } from '../../lib/chipTone'
import { usePersistentState } from '../../lib/usePersistentState'
import { getActiveProjectIdSnapshot } from '../../lib/activeProject'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { SettingsChangeHint } from './SettingsChangeHint'
import { StoredSecretStatus } from './StoredSecretStatus'
import { SettingsFormFooter } from './SettingsFormFooter'
import { changedSettings, countChangedFields, settingsFormBase } from './settingsDiff'
import { useByokPool } from './ByokPoolContext'
import { providerStatusView } from './keyStatus'
import { SettingsList, SettingsRow, type RowStatusValue } from './SettingsRow'
import { SettingsFold } from '../ui/DeveloperDetails'
import { slackAlertStatus, slackCanOfferTest } from './slackAlertStatus'
import { fixBranchFieldState } from './fixBranchField'
import { sentryDsnFieldNote, sentryRowStatus, useSentryConnection } from '../../lib/useSentryConnection'
import { HelpNote } from '../ui/HelpNote'
import type { HealthRow, PlatformResponse } from '../integrations/types'
import { describeApiError } from '../../lib/humanizeApiError'

/** Tri-state select values for `widget_brand_footer` (null = plan default). */
type BrandFooterChoice = 'default' | 'on' | 'off'

/** The choices of the "Show the line" field. */
const BRAND_FOOTER_WORDS: Record<BrandFooterChoice, string> = { default: 'Plan default', on: 'Always show', off: 'Never show' }

function brandFooterToChoice(value: boolean | null | undefined): BrandFooterChoice {
  if (value === true) return 'on'
  if (value === false) return 'off'
  return 'default'
}

function choiceToBrandFooter(choice: BrandFooterChoice): boolean | null {
  if (choice === 'on') return true
  if (choice === 'off') return false
  return null
}

interface ProjectSettings {
  slack_webhook_url?: string
  slack_channel_id?: string
  slack_team_id?: string
  sentry_dsn?: string
  sentry_webhook_secret?: string
  /** Server flags beside masked secrets: the value itself never reaches the console. */
  sentry_webhook_secret_set?: boolean
  slack_webhook_url_set?: boolean
  /** True when this project's Slack bot token is stored. The token itself never arrives. */
  slack_bot_token_ref_set?: boolean
  sentry_consume_user_feedback?: boolean
  stage2_model?: string
  /** Quick check (Stage 1) model. Claude ids only; the server rejects others. */
  stage1_model?: string
  /** Model that grades the triage on /judge. Claude ids only. */
  judge_model?: string
  /** Model Mushi's own fix agent writes fixes with. Claude ids only. */
  claude_default_model?: string
  stage1_confidence_threshold?: number
  dedup_threshold?: number
  embedding_model?: string
  crawl_max_pages_per_day?: number
  crawl_max_runs_per_day?: number
  tdd_max_gens_per_day?: number
  /** Branch name template for fix-worker PRs: <type>/MUSHI-{reportId}-… plus {category}, {date}, {shortId}. */
  fix_branch_template?: string
  /** "Bug reports by Mushi" mark on the feedback widget. `null`/absent =
   *  plan default (on for Free, off for paid and self-host). */
  widget_brand_footer?: boolean | null
  /** Linked Supabase project (20-char ref). The token is a key under AI keys. */
  supabase_project_ref?: string | null
  /** The app's web address: Screens' "Check my site" and Mushi's crawls read it. */
  crawler_base_url?: string | null
}

/** Where a scoped Supabase access token is created. */
const SUPABASE_TOKENS_URL = 'https://supabase.com/dashboard/account/tokens'
/** Short branch names by default (ADR 0075): one branch per bug, `mushi/fix-<6>`. */
const DEFAULT_BRANCH_TEMPLATE = SHORT_FIX_BRANCH_TEMPLATE
/** The model each job really runs: column defaults and retired ids resolve like the server does. */
const eff = effectiveModelId

/** 0.85 as the slider shows it: "85%". */
const asPercent = (v: number) => `${Math.round(v * 100)}%`

/** Ids inside the Advanced group: a link to any of them opens it. */
const GENERAL_ADVANCED_ANCHORS: readonly string[] = [
  'settings-advanced',
  'close-account',
  'slack-webhook',
  'error-tracking',
  'supabase',
  'bug-sorting',
  'stage1-confidence',
  'dedup',
  'fix-branch',
  'daily-limits',
  'crawl-pages',
  'crawl-runs',
  'tdd-gens',
  'widget',
  'widget-brand-footer',
]

/**
 * `children`: the app's other settings that save on their own (what Mushi does with a bug, spend
 * limits). They stand between what every app needs and the closed Advanced group, and mount once this
 * panel's settings have landed, so its growth never pushes them.
 */
export function GeneralPanel({ slackCanPost, children }: { slackCanPost?: boolean | null; children?: ReactNode }) {
  const toast = useToast()
  const entitlements = useEntitlements()
  const { data, loading, error, reload } = usePageData<ProjectSettings>('/v1/admin/settings')
  const pool = useByokPool(!entitlements.loading && entitlements.has('byok'))
  // The same verdict the Integrations card shows, from the same inputs, so
  // the two pages never disagree about Sentry.
  const sentryShared = useSentryConnection()
  // The same credentials read (cached): says where Sentry's connection comes from when no DSN is saved.
  const sentryPlatform = usePageData<PlatformResponse>('/v1/admin/integrations/platform')
  // The Slack probe the Integrations card reads (same request, cached), so a
  // test sent from either page shows on both.
  const health = usePageData<{ history: HealthRow[] }>('/v1/admin/health/history')
  const slackProbe = health.data?.history?.find((h) => h.kind === 'slack')
  const [draft, setDraft] = useState<ProjectSettings | null>(null)
  const location = useLocation()
  const [advancedChoice, setAdvancedChoice] = useState<{ nav: string; open: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const [showLegacyWebhook, setShowLegacyWebhook] = usePersistentState(
    'settings:general:slack-webhook-open',
    false,
    { projectId: getActiveProjectIdSnapshot(), validate: (v): v is boolean => typeof v === 'boolean' },
  )
  // The four model pickers were about 340 words a new user scrolled past on
  // a ~2,600-word tab; the defaults work, so they wait behind one row
  // (integrator's new-user walk, 2026-10-28).
  const [showModels, setShowModels] = usePersistentState(
    'settings:general:models-open',
    false,
    { projectId: getActiveProjectIdSnapshot(), validate: (v): v is boolean => typeof v === 'boolean' },
  )

  // Masked secrets start empty in the form; their `_set` flags say whether one is stored.
  const saved: ProjectSettings = useMemo(() => settingsFormBase(data), [data])
  const settings: ProjectSettings = draft ?? saved

  const update = (patch: Partial<ProjectSettings>) => setDraft({ ...settings, ...patch })

  const dirty = draft != null
  const [testingSlack, setTestingSlack] = useState(false)
  const [slackTest, setSlackTest] = useState<{ ok: boolean; at: string; reason?: string } | null>(null)

  async function testSlack() {
    setTestingSlack(true)
    const res = await apiFetch('/v1/admin/settings/test-slack', { method: 'POST' })
    setTestingSlack(false)
    const slackSaidNo = res.error?.code === 'SLACK_API_ERROR' || res.error?.code === 'WEBHOOK_ERROR'
    const reason = res.ok || slackSaidNo ? undefined : describeApiError(res.error, '').hint
    setSlackTest({ ok: res.ok, at: new Date().toISOString(), reason })
  }

  const changeCount = dirty
    ? countChangedFields([
        { current: settings.slack_webhook_url ?? '', saved: saved.slack_webhook_url ?? '' },
        { current: settings.slack_channel_id ?? '', saved: saved.slack_channel_id ?? '' },
        { current: settings.sentry_dsn ?? '', saved: saved.sentry_dsn ?? '' },
        { current: settings.sentry_webhook_secret ?? '', saved: saved.sentry_webhook_secret ?? '' },
        { current: settings.sentry_consume_user_feedback ?? true, saved: saved.sentry_consume_user_feedback ?? true },
        { current: eff(settings.stage2_model, 'diagnosis'), saved: eff(saved.stage2_model, 'diagnosis') },
        { current: eff(settings.stage1_model, 'quick_check'), saved: eff(saved.stage1_model, 'quick_check') },
        { current: eff(settings.judge_model, 'judge'), saved: eff(saved.judge_model, 'judge') },
        { current: eff(settings.claude_default_model, 'fix'), saved: eff(saved.claude_default_model, 'fix') },
        { current: settings.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold, saved: saved.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold },
        { current: settings.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold, saved: saved.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold },
        { current: settings.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day, saved: saved.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day },
        { current: settings.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day, saved: saved.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day },
        { current: settings.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day, saved: saved.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day },
        { current: settings.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE, saved: saved.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE },
        { current: settings.supabase_project_ref ?? '', saved: saved.supabase_project_ref ?? '' },
        { current: settings.crawler_base_url ?? '', saved: saved.crawler_base_url ?? '' },
        { current: brandFooterToChoice(settings.widget_brand_footer), saved: brandFooterToChoice(saved.widget_brand_footer) },
      ])
    : 0

  async function save() {
    setSaving(true)
    const res = await apiFetch('/v1/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(changedSettings(settings, saved)),
    })
    setSaving(false)
    if (res.ok) {
      toast.success('Settings saved')
      setDraft(null)
      reload()
    } else {
      toast.error('Your settings were not saved', res.error?.message)
    }
  }

  if (loading) return <PanelSkeleton rows={4} label="Loading settings" inCard={false} />
  if (error) return <PageLoadError resource="your settings" error={error} onRetry={reload} />

  // ── Statuses: what is saved, and what Mushi has actually confirmed ──────────
  // A channel id alone cannot post. slackCanPost covers an org or operator
  // bot that this project's settings row does not list; null means that has not been read, so the row
  // then never says there is no bot.
  const slackInput = {
    channelId: saved.slack_channel_id,
    webhookSet: saved.slack_webhook_url_set === true,
    botSet: saved.slack_bot_token_ref_set === true,
    canPost: slackCanPost,
    tested: slackTest,
    probe: slackProbe,
  }
  const slackStatus: RowStatusValue = slackAlertStatus(slackInput)
  const canTestSlack = slackCanOfferTest(slackInput)

  // What this page alone can see: a DSN and a webhook secret are saved, or
  // they are not. It is never a verdict — Sentry can be connected and
  // delivering with its org slug and auth token, which live on Integrations.
  const sentryDsnSaved = Boolean(saved.sentry_dsn)
  const sentrySavedHint: RowStatusValue = !sentryDsnSaved
    ? { state: 'not_connected' }
    : saved.sentry_webhook_secret_set !== true
      ? { state: 'attention', detail: "Add the webhook secret below, or Mushi Mushi can't accept Sentry's deliveries." }
      : { state: 'checking', detail: 'Saved. The Integrations page shows when Sentry sends its first error.' }
  // The shared verdict wins once the credentials and probes have been read;
  // the saved-value line fills in a detail the verdict leaves empty, and
  // stands in while there is nothing to check (no Sentry credentials yet).
  const sentryStatus: RowStatusValue = sentryRowStatus(sentryShared, sentrySavedHint)
  const sentryDsnNote = sentryDsnFieldNote({ dsnSaved: sentryDsnSaved, shared: sentryShared, platform: sentryPlatform.data })

  const supabaseRefSaved = Boolean(saved.supabase_project_ref)
  const supabaseKeyView = providerStatusView('supabase', pool.data?.keys ?? [], pool.data?.legacyKeys ?? [], {
    providerName: 'Supabase',
    emptyDetail: 'Add a read-only token under AI keys → Supabase.',
  })
  const supabaseStatus: RowStatusValue = !supabaseRefSaved
    ? { state: 'not_connected' }
    : supabaseKeyView

  const branchExample = fixBranchExample(settings.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE)
  const branch = fixBranchFieldState({
    current: settings.fix_branch_template,
    saved: saved.fix_branch_template,
    defaultValue: DEFAULT_BRANCH_TEMPLATE,
  })
  // A click opens or closes Advanced until the next navigation. Otherwise it is open when a link
  // points into it, or when the saved branch pattern is refused: the banner's "Fix pattern" and
  // the footer's "Fix the branch name pattern first" both need that field on screen.
  const advancedLinked = GENERAL_ADVANCED_ANCHORS.includes(location.hash.slice(1))
  const advancedChosen = advancedChoice && advancedChoice.nav === location.key ? advancedChoice.open : null
  const showAdvanced = advancedChosen ?? (advancedLinked || Boolean(branch.error))
  const toggleAdvanced = () => setAdvancedChoice({ nav: location.key, open: !showAdvanced })

  const testMessage =
    canTestSlack && entitlements.canEditProject ? (
      <Btn kind="send" size="sm" variant="ghost" loading={testingSlack} onClick={() => void testSlack()}>
        Send test message
      </Btn>
    ) : null
  const testResult = slackTest && (
    <ResultChip tone={slackTest.ok ? 'success' : 'error'} at={slackTest.at}>
      {slackTest.ok ? 'Test message sent' : 'Test message failed'}
    </ResultChip>
  )
  const closeAccount = <CloseAccountCard id={SETTINGS_SECTION_IDS.closeAccount} />

  if (!mayManageActiveOrg(entitlements.projectRole)) {
    return (
      <GeneralReadout
        saved={saved}
        slack={{ status: slackStatus, action: testMessage, result: testResult }}
        sentryStatus={sentryStatus}
        supabaseStatus={supabaseStatus}
        branchPattern={saved.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE}
        widgetLine={BRAND_FOOTER_WORDS[brandFooterToChoice(saved.widget_brand_footer)]}
        advanced={{ open: showAdvanced, onToggle: toggleAdvanced }}
        closeAccount={closeAccount}
      >
        {children}
      </GeneralReadout>
    )
  }

  return (
    <>
      {/* Every app needs one for Screens; no tab had the field (live walk 2026-12-01: 6 of 8 apps refused). */}
      <SettingsList title="Your app">
        {/* r8 walk #22: this address is what the checks use; Home shows the watched site first when there is one.
            One short sentence: a purpose over 90 characters splits behind an (i), one more control, and
            every word counts against the page's budget (SettingsPage.controls.test.tsx: 37 controls,
            394 words). Home's own link says which site it opens. */}
        <SettingsRow id="web-address" title="Web address" purpose="Screens and acceptance checks use it.">
          <Input
            aria-label="Your app's web address"
            type="url"
            value={settings.crawler_base_url ?? ''}
            onChange={(e) => update({ crawler_base_url: e.target.value.trim() })}
            placeholder="e.g. https://your.app"
            autoComplete="url"
            spellCheck={false}
            validate={httpsUrl()}
          />
          <SettingsChangeHint current={settings.crawler_base_url ?? ''} saved={saved.crawler_base_url ?? ''} kind="url" />
        </SettingsRow>
        <SettingsRow
          id="slack"
          title="Bug alerts in Slack"
          purpose="Posts each new bug with Review and Fix buttons. Not the team Slack bot."
          status={slackStatus}
          action={
            canTestSlack ? (
              testMessage
            ) : !slackInput.botSet && slackCanPost !== null && !slackCanPost ? (
              // A direct way to connect it (Screens check 2026-12-05: "Disconnected Slack setup has no direct route").
              <Btn kind="open" size="sm" variant="ghost" to="/integrations/config#slack">
                Connect Slack
              </Btn>
            ) : null
          }
        >
          <Input
            label="Channel ID"
            helpId="settings.general.slack_channel_id"
            type="text"
            value={settings.slack_channel_id ?? ''}
            onChange={(e) => update({ slack_channel_id: e.target.value.trim() })}
            // An empty field showing a real-looking ID read as already filled in (2026-10-28).
            placeholder="e.g. C0123ABCDEF"
          />
          <p className="text-xs text-fg-faint">
            {/* One instruction line each (text walls round 3); "not the team bot" is the row's purpose already. */}
            {slackInput.botSet || slackCanPost || slackCanPost === null
              ? "Copy the ID from the channel's details in Slack, then invite the Mushi Mushi bot."
              : 'Needs the Mushi Mushi Slack app, or the older webhook under Advanced.'}
          </p>

          <SettingsChangeHint current={settings.slack_channel_id ?? ''} saved={saved.slack_channel_id ?? ''} kind="text" />
          {testResult}
        </SettingsRow>
      </SettingsList>

      {children}

      {/* Advanced: closed until asked, rendered only when open (ADR 0069). The form keeps every
          value in its own state, so closing it loses nothing and Save still counts its changes. */}
      <SettingsFold
        id="settings-advanced"
        title="Advanced"
        // What it holds, in words rather than a 19-word sentence (text walls round 3).
        holds={['Sentry', 'Slack webhook', 'Supabase link', 'Bug sorting', 'Daily limits', 'Widget line', 'Close account']}
        open={showAdvanced}
        onToggle={toggleAdvanced}
        bodyId="settings-advanced-body"
        toggleTestId="settings-advanced-toggle"
      />
      {showAdvanced && (
      <div id="settings-advanced-body" className="space-y-4">
      <SettingsList title="Connections">
        <SettingsRow
          id="slack-webhook"
          title="Older Slack webhook"
          tag="Older Slack alerts"
          purpose="A simpler way to post alerts, without threads or buttons. Use the channel above if you can."
          status={
            saved.slack_webhook_url_set
              ? { state: 'checking', detail: 'Saved.' }
              : { state: 'not_connected' }
          }
          action={
            <Btn kind="open" glyph="down"
              size="sm"
              variant="ghost"
              aria-expanded={showLegacyWebhook}
              onClick={() => setShowLegacyWebhook(!showLegacyWebhook)}
            >
              {showLegacyWebhook ? 'Hide' : saved.slack_webhook_url_set ? 'Change' : 'Set up'}
            </Btn>
          }
        >
          {showLegacyWebhook ? (
            <>
              <SecretInput
                label="Webhook URL"
                helpId="settings.general.slack_webhook_url"
                value={settings.slack_webhook_url ?? ''}
                onChange={(e) => update({ slack_webhook_url: e.target.value })}
                placeholder={
                  saved.slack_webhook_url_set
                    ? 'Saved. Paste a new URL to replace it.'
                    : 'https://hooks.slack.com/services/...'
                }
                validate={slackWebhookUrl()}
              />
              <SettingsChangeHint current={settings.slack_webhook_url ?? ''} saved={saved.slack_webhook_url ?? ''} kind="url" />
              <StoredSecretStatus
                column="slack_webhook_url"
                label="Slack webhook URL"
                isSet={saved.slack_webhook_url_set === true}
                consequence="Bug alerts stop posting through this webhook. The Slack channel above is not affected."
                onRemoved={reload}
              />
            </>
          ) : null}
        </SettingsRow>
        <SettingsRow
          id="error-tracking"
          title="Sentry"
          purpose="Turns production errors and Sentry user feedback into Mushi Mushi reports."
          status={sentryStatus}
        >
          {/* The DSN carries the public key; mask it like the webhook secret below. */}
          <SecretInput
            label="Sentry DSN (optional)"
            helpId="settings.general.sentry_dsn"
            value={settings.sentry_dsn ?? ''}
            onChange={(e) => update({ sentry_dsn: e.target.value })}
            placeholder="e.g. https://<key>@o0.ingest.sentry.io/<project-id>"
            validate={sentryDsn()}
          />
          {/* An empty DSN beside "Working" read as broken: say why it can stay empty. */}
          {sentryDsnNote && (
            <p className="-mt-1 text-xs text-fg-muted" data-testid="sentry-dsn-note">
              {sentryDsnNote}
            </p>
          )}
          <SettingsChangeHint current={settings.sentry_dsn ?? ''} saved={saved.sentry_dsn ?? ''} kind="secret" />
          <SecretInput
            label="Webhook secret"
            helpId="settings.general.sentry_webhook_secret"
            value={settings.sentry_webhook_secret ?? ''}
            onChange={(e) => update({ sentry_webhook_secret: e.target.value })}
            placeholder={saved.sentry_webhook_secret_set ? 'Saved. Paste a new secret to replace it.' : 'Client Secret'}
            validate={token({ minLength: 16 })}
          />
          {/* Where it comes from, as helper text: as a placeholder it was cut to "From Sentry → Settings → Integra" on a phone. */}
          {!saved.sentry_webhook_secret_set && (
            <p className="-mt-1 text-xs text-fg-muted">In Sentry: Settings → Integrations → your integration → Client Secret.</p>
          )}
          <SettingsChangeHint current={settings.sentry_webhook_secret ?? ''} saved={saved.sentry_webhook_secret ?? ''} kind="secret" />
          <StoredSecretStatus
            column="sentry_webhook_secret"
            label="Sentry webhook secret"
            isSet={saved.sentry_webhook_secret_set === true}
            consequence="Mushi Mushi rejects Sentry deliveries until you paste a new secret."
            onRemoved={reload}
          />
          <Checkbox
            label="Also turn Sentry user feedback into reports"
            helpId="settings.general.sentry_consume_user_feedback"
            checked={settings.sentry_consume_user_feedback ?? true}
            onChange={(v) => update({ sentry_consume_user_feedback: v })}
          />
          <SettingsChangeHint
            current={settings.sentry_consume_user_feedback ?? true}
            saved={saved.sentry_consume_user_feedback ?? true}
            kind="bool"
          />
        </SettingsRow>
        <SettingsRow
          id="supabase"
          title="Supabase project"
          tag="Read-only database link"
          purpose="Diagnoses can read its schema, advisors, edge functions and logs. Mushi Mushi never writes to it."
          status={supabaseStatus}
          action={
            <Btn kind="open" size="sm" variant="ghost" to="/settings?tab=byok#key-supabase">
              {supabaseKeyView.state === 'not_connected' ? 'Add token' : 'Manage token'}
            </Btn>
          }
        >
          <Input
            label="Supabase project ref"
            helpId="settings.general.supabase_project_ref"
            type="text"
            value={settings.supabase_project_ref ?? ''}
            onChange={(e) => update({ supabase_project_ref: e.target.value.trim() })}
            placeholder="e.g. abcdefghijklmnopqrst"
            autoComplete="off"
            spellCheck={false}
            validate={supabaseProjectRef()}
          />
          {/* The setup step and its link stay on screen; the token's scope sits in the (i) (text walls round 3, regression fix). */}
          <div className="flex flex-wrap items-center gap-1 text-xs text-fg-secondary">
            <span>
              The 20 characters in https://&lt;ref&gt;.supabase.co, then a scoped token at{' '}
              <a href={SUPABASE_TOKENS_URL} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>
                supabase.com/dashboard/account/tokens
              </a>
              .
            </span>
            <HelpNote>
              The token: this project only, Read access to Database, Edge Functions, Advisors and Logs, and an expiry date.
            </HelpNote>
          </div>
          <SettingsChangeHint current={settings.supabase_project_ref ?? ''} saved={saved.supabase_project_ref ?? ''} kind="text" />
        </SettingsRow>
      </SettingsList>

      <SettingsList id="bug-sorting" title="Bug sorting" description="How the AI scores, groups and fixes incoming bugs.">
        <SettingsRow
          title="AI models"
          purpose="Mushi Mushi picks a model for each job. Change one only to trade cost for quality."
          action={
            <Btn kind="open" glyph="down" size="sm" variant="ghost" aria-expanded={showModels} onClick={() => setShowModels(!showModels)}>
              {showModels ? 'Hide models' : 'Change models'}
            </Btn>
          }
        />
        {showModels ? (
          <>
            <SettingsRow
              title="Diagnosis model"
              tag="Model that sorts bugs"
              purpose="The AI model that decides each bug's severity and category. To run on OpenAI instead, switch Run AI on under AI keys."
            >
              {/* No OpenAI ids here: a GPT id went to the Claude call, failed, and the
                  fallback ran on its own default. "Run AI on" is the real switch (ADR 0039). */}
              <ClaudeModelSelect
                role="diagnosis"
                helpId="settings.general.stage2_model"
                value={settings.stage2_model}
                onChange={(id) => update({ stage2_model: id })}
              />
              <SettingsChangeHint current={eff(settings.stage2_model, 'diagnosis')} saved={eff(saved.stage2_model, 'diagnosis')} />
            </SettingsRow>
            <SettingsRow
              title="Quick check model"
              purpose="The fast first pass that sorts the easy bugs. The rest go on to the diagnosis model."
            >
              <ClaudeModelSelect
                role="quick_check"
                helpId="settings.general.stage1_model"
                value={settings.stage1_model}
                onChange={(id) => update({ stage1_model: id })}
              />
              <SettingsChangeHint current={eff(settings.stage1_model, 'quick_check')} saved={eff(saved.stage1_model, 'quick_check')} />
            </SettingsRow>
            <SettingsRow
              title="Review model"
              purpose="The model Review uses to double-check a sample of diagnoses."
            >
              <ClaudeModelSelect
                role="judge"
                helpId="settings.general.judge_model"
                value={settings.judge_model}
                onChange={(id) => update({ judge_model: id })}
              />
              <SettingsChangeHint current={eff(settings.judge_model, 'judge')} saved={eff(saved.judge_model, 'judge')} />
            </SettingsRow>
            <SettingsRow
              title="Fix model"
              tag="Costliest AI call"
              purpose="The model Mushi Mushi's own fix agent writes fixes with. Fixes cost the most of any AI call."
            >
              <ClaudeModelSelect
                role="fix"
                helpId="settings.general.fix_model"
                value={settings.claude_default_model}
                onChange={(id) => update({ claude_default_model: id })}
              />
              <SettingsChangeHint current={eff(settings.claude_default_model, 'fix')} saved={eff(saved.claude_default_model, 'fix')} />
            </SettingsRow>
          </>
        ) : null}
        <SettingsRow
          title="Quick check confidence"
          tag="Second-opinion threshold"
          purpose="A fast first pass sorts the easy bugs. Below this confidence, the diagnosis model above takes a second look."
        >
          <Slider
            label="Confidence needed"
            helpId="settings.general.stage1_confidence_threshold"
            value={settings.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold}
            onChange={(v) => update({ stage1_confidence_threshold: v })}
          />
          <SettingDefaultActions
            id="stage1-confidence"
            current={settings.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold}
            defaultValue={GENERAL_DEFAULTS.stage1_confidence_threshold}
            format={asPercent}
            onApply={(v) => update({ stage1_confidence_threshold: v })}
          />
          <SettingsChangeHint
            current={settings.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold}
            saved={saved.stage1_confidence_threshold ?? GENERAL_DEFAULTS.stage1_confidence_threshold}
            kind="number"
          />
        </SettingsRow>
        <SettingsRow
          title="Grouping similar bugs"
          tag="How alike duplicates must be"
          purpose="Higher: only near-identical reports merge. Lower: fewer duplicates, but unrelated bugs may end up together."
        >
          <Slider
            label="Similarity needed"
            helpId="settings.general.dedup_threshold"
            value={settings.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold}
            onChange={(v) => update({ dedup_threshold: v })}
          />
          <SettingDefaultActions
            id="dedup"
            current={settings.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold}
            defaultValue={GENERAL_DEFAULTS.dedup_threshold}
            format={asPercent}
            onApply={(v) => update({ dedup_threshold: v })}
          />
          <SettingsChangeHint current={settings.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold} saved={saved.dedup_threshold ?? GENERAL_DEFAULTS.dedup_threshold} kind="number" />
        </SettingsRow>
        <SettingsRow
          title="Fix branch names"
          purpose={
            <>
              The name of each branch Mushi Mushi opens for a fix, one per bug. The default is{' '}
              <code>{'mushi/fix-{id6}'}</code>. A custom name starts with a type and{' '}
              <code>{'MUSHI-{reportId}-'}</code>.
            </>
          }
        >
          <Input
            label="Branch name pattern"
            helpId="settings.general.fix_branch_template"
            type="text"
            value={settings.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE}
            onChange={(e) => update({ fix_branch_template: e.target.value })}
            placeholder={DEFAULT_BRANCH_TEMPLATE}
            validate={fixBranchTemplate()}
            error={branch.error ?? undefined}
          />
          <p className="text-xs text-fg-faint">
            Example: <code>{branchExample}</code>
          </p>
          <SettingDefaultActions
            id="fix-branch"
            current={settings.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE}
            defaultValue={DEFAULT_BRANCH_TEMPLATE}
            onApply={(v) => update({ fix_branch_template: v })}
          />
          <SettingsChangeHint
            current={settings.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE}
            saved={saved.fix_branch_template ?? DEFAULT_BRANCH_TEMPLATE}
            kind="text"
          />
        </SettingsRow>
      </SettingsList>

      <SettingsList
        id="daily-limits"
        title="Daily limits"
        description="Caps on automatic work each day. When one is reached, new runs wait until midnight UTC instead of running up a bill."
      >
        <SettingsRow title="Web pages read per day" purpose="Pages Firecrawl may read across all crawls.">
          <RangeField
            label="Pages per day"
            min={10}
            max={500}
            step={10}
            value={settings.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day}
            onChange={(v) => update({ crawl_max_pages_per_day: v })}
          />
          <SettingDefaultActions
            id="crawl-pages"
            current={settings.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day}
            defaultValue={GENERAL_DEFAULTS.crawl_max_pages_per_day}
            onApply={(v) => update({ crawl_max_pages_per_day: v })}
          />
          <SettingsChangeHint current={settings.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day} saved={saved.crawl_max_pages_per_day ?? GENERAL_DEFAULTS.crawl_max_pages_per_day} kind="number" />
        </SettingsRow>
        <SettingsRow title="Crawls per day" purpose="How many separate crawls of your app may start.">
          <RangeField
            label="Crawls per day"
            min={1}
            max={50}
            step={1}
            value={settings.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day}
            onChange={(v) => update({ crawl_max_runs_per_day: v })}
          />
          <SettingDefaultActions
            id="crawl-runs"
            current={settings.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day}
            defaultValue={GENERAL_DEFAULTS.crawl_max_runs_per_day}
            onApply={(v) => update({ crawl_max_runs_per_day: v })}
          />
          <SettingsChangeHint current={settings.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day} saved={saved.crawl_max_runs_per_day ?? GENERAL_DEFAULTS.crawl_max_runs_per_day} kind="number" />
        </SettingsRow>
        <SettingsRow title="Tests written per day" purpose="How many browser tests Mushi Mushi may write from your user stories.">
          <RangeField
            label="Tests per day"
            min={1}
            max={100}
            step={1}
            value={settings.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day}
            onChange={(v) => update({ tdd_max_gens_per_day: v })}
          />
          <SettingDefaultActions
            id="tdd-gens"
            current={settings.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day}
            defaultValue={GENERAL_DEFAULTS.tdd_max_gens_per_day}
            onApply={(v) => update({ tdd_max_gens_per_day: v })}
          />
          <SettingsChangeHint current={settings.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day} saved={saved.tdd_max_gens_per_day ?? GENERAL_DEFAULTS.tdd_max_gens_per_day} kind="number" />
        </SettingsRow>
      </SettingsList>

      <SettingsList title="Feedback widget" description="The bug-report button inside your app.">
        <SettingsRow
          id="widget"
          title="“Bug reports by Mushi Mushi” line"
          tag="On for Free, off for paid"
          purpose="A small line at the foot of the widget that links to Mushi Mushi. On by default for Free, off for paid and self-hosted."
        >
          <SelectField
            label="Show the line"
            id="widget-brand-footer"
            value={brandFooterToChoice(settings.widget_brand_footer)}
            onChange={(e) => update({ widget_brand_footer: choiceToBrandFooter(e.target.value as BrandFooterChoice) })}
          >
            {/* The row's purpose says what the plan default is; the long label was cut off on a phone. */}
            <option value="default">{BRAND_FOOTER_WORDS.default}</option>
            <option value="on">{BRAND_FOOTER_WORDS.on}</option>
            <option value="off">{BRAND_FOOTER_WORDS.off}</option>
          </SelectField>
          <SettingsChangeHint
            current={brandFooterToChoice(settings.widget_brand_footer)}
            saved={brandFooterToChoice(saved.widget_brand_footer)}
            kind="text"
          />
        </SettingsRow>
      </SettingsList>
      {/* Rare and cannot be undone, so it is only here, in the closed group (ADR 0069 budget). */}
      {closeAccount}
      </div>
      )}

      <SettingsFormFooter
        dirty={dirty}
        saving={saving}
        changeCount={changeCount}
        onSave={() => void save()}
        onDiscard={() => setDraft(null)}
        blockedReason={branch.blocksSave ? `Fix the branch name pattern first. ${branch.error}` : null}
      />

      {/* Onboarding emails are account-wide (the console help index is on Health): they
          moved to "For every app" (AccountWideSettings) on 2026-12-01. */}
    </>
  )
}

interface SliderProps {
  label: string
  value: number
  onChange: (v: number) => void
  /** Optional id into `apps/admin/src/lib/configDocs.ts`. */
  helpId?: string
}

/** 0.50–0.99 threshold slider, shown as a percentage. */
function Slider({ label, value, onChange, helpId }: SliderProps) {
  return (
    <label className="block space-y-1">
      <span className="flex items-center gap-1 text-sm text-fg-secondary">
        {label}: <span className="font-medium tabular-nums text-fg">{Math.round(value * 100)}%</span>
        {helpId && <ConfigHelp helpId={helpId} />}
      </span>
      <input
        type="range"
        aria-label={label}
        min="0.5"
        max="0.99"
        step="0.01"
        className="w-full accent-brand"
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </label>
  )
}

function RangeField({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
}) {
  return (
    <label className="block space-y-1">
      <span className="text-sm text-fg-secondary">
        {label}: <span className="font-medium tabular-nums text-fg">{value}</span>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        className="w-full accent-brand"
        value={value}
        onChange={(e) => onChange(parseInt(e.target.value, 10))}
      />
    </label>
  )
}
