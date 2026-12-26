/**
 * FILE: apps/admin/src/components/integrations/SentryIntakePanel.tsx
 * PURPOSE: "What Mushi files from Sentry" on the Sentry card (ADR 0076).
 *          Which Sentry issues become signals instead of bugs (web vitals,
 *          titles the app names as noise, issues under a minimum), the
 *          optional level and environment filters, what a fix agent's
 *          no-PR verdict does to the Sentry issue, and how many issues
 *          intake left out in the last 30 days, so nothing disappears
 *          silently. GET/PUT /v1/admin/projects/:id/sentry/policy.
 */

import { useEffect, useState } from 'react'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useActiveProjectId } from '../ProjectSwitcher'
import { Btn, ErrorAlert, Input, SelectField, Toggle } from '../ui'
import { Readout } from '../settings/SettingsRow'
import {
  filteredReasonLabel,
  formFromPolicy,
  policyBody,
  SENTRY_LEVELS,
  type SentryPolicyForm,
  type SentryPolicyResponse,
} from '../../lib/sentryPolicy'

const onOff = (on: boolean): string => (on ? 'On' : 'Off')

interface Props {
  /** False for a member or viewer: they read what is saved, an owner or admin changes it. */
  canManage?: boolean
  /** Whether the automatic import is on: the only path that re-checks the event/user minimum. */
  autoImportOn?: boolean
}

/**
 * What the event/user minimum depends on, in one sentence. Sentry's alerts
 * carry no counts and its issue webhooks fire once, on creation, so only the
 * automatic import sees an issue's counts grow. @internal Exported for tests.
 */
export function minimumHint(autoImportOn: boolean): string {
  return autoImportOn
    ? 'The automatic import checks the counts every 15 minutes; an issue that reaches the minimum becomes a bug.'
    : 'Only the automatic import checks the counts again. With it off, an issue under the minimum stays under Trouble nobody reported and leaves after 14 days.'
}

export function SentryIntakePanel({ canManage = true, autoImportOn = false }: Props) {
  const projectId = useActiveProjectId()
  const page = usePageData<SentryPolicyResponse>(projectId ? `/v1/admin/projects/${projectId}/sentry/policy` : null)
  const [form, setForm] = useState<SentryPolicyForm | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (page.data?.policy) setForm(formFromPolicy(page.data.policy))
  }, [page.data])

  if (!projectId) return null
  if (page.error && !page.data) {
    return (
      <div className="border-t border-rule-subtle mt-3 pt-3">
        <ErrorAlert title="Sentry intake settings did not load" message={page.error} onRetry={page.reload} />
      </div>
    )
  }
  if (!form || !page.data) return null

  const set = <K extends keyof SentryPolicyForm>(key: K, value: SentryPolicyForm[K]) => {
    setSaved(false)
    setForm({ ...form, [key]: value })
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/sentry/policy`, {
      method: 'PUT',
      body: JSON.stringify(policyBody(form)),
    })
    setSaving(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'Could not save the settings.')
      return
    }
    setSaved(true)
    page.reload()
  }

  const { filtered, filteredTotal, days } = page.data
  const disabled = saving
  const minimum = form.minEvents.trim() || form.minUsers.trim() ? (
    <p className="text-xs text-fg-muted" data-testid="sentry-minimum-hint">
      {minimumHint(autoImportOn)}
    </p>
  ) : null

  return (
    <div className="border-t border-rule-subtle mt-3 pt-3 space-y-3">
      <div className="space-y-1">
        <p className="text-xs font-medium text-fg">What Mushi Mushi files from Sentry</p>
        {filteredTotal === 0 ? (
          <p className="text-xs text-fg-faint leading-snug">Nothing was left out of Bugs in the last {days} days.</p>
        ) : (
          <div className="text-2xs text-fg-muted leading-snug">
            <p>
              Last {days} days: {filteredTotal} Sentry {filteredTotal === 1 ? 'issue was' : 'issues were'} not filed as bugs.
            </p>
            <ul className="mt-0.5 space-y-0.5">
              {filtered.map((r) => (
                <li key={r.reason} className="flex justify-between gap-2 min-w-0">
                  <span className="truncate">{filteredReasonLabel(r.reason)}</span>
                  <span className="tabular-nums text-fg">{r.count}</span>
                </li>
              ))}
            </ul>
            <p className="mt-0.5 text-fg-faint">Signals are listed under Trouble nobody reported for 14 days.</p>
          </div>
        )}
      </div>

      {canManage ? (
        <>
          <div className="space-y-2">
            <Toggle
              label="File slow-page web vitals (Poor INP, LCP, CLS) as signals"
              checked={form.webVitalsAsSignals}
              onChange={(v) => set('webVitalsAsSignals', v)}
              disabled={disabled}
              helpId="integrations.sentry.web_vitals_signals"
            />
            <Input
              label="Also file as signals: titles containing"
              placeholder="Failed to download from, Gateway Timeout"
              value={form.titlePatterns}
              onChange={(e) => set('titlePatterns', e.target.value)}
              disabled={disabled}
              helpId="integrations.sentry.signal_title_patterns"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <SelectField
                label="Lowest level to file"
                value={form.minLevel}
                onChange={(e) => set('minLevel', e.target.value)}
                disabled={disabled}
                helpId="integrations.sentry.min_level"
              >
                <option value="">Every level</option>
                {SENTRY_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </SelectField>
              <Input
                label="Events before it is a bug"
                inputMode="numeric"
                placeholder="No minimum"
                value={form.minEvents}
                onChange={(e) => set('minEvents', e.target.value)}
                disabled={disabled}
                helpId="integrations.sentry.min_events"
              />
              <Input
                label="Users before it is a bug"
                inputMode="numeric"
                placeholder="No minimum"
                value={form.minUsers}
                onChange={(e) => set('minUsers', e.target.value)}
                disabled={disabled}
                helpId="integrations.sentry.min_events"
              />
            </div>
            {minimum}
            <Input
              label="Only these environments"
              placeholder="Every environment"
              value={form.environments}
              onChange={(e) => set('environments', e.target.value)}
              disabled={disabled}
              helpId="integrations.sentry.environments"
            />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-fg">When a fix agent opens no pull request</p>
            <Toggle
              label="Say why on the Sentry issue, with a link to the report"
              checked={form.verdictComments}
              onChange={(v) => set('verdictComments', v)}
              disabled={disabled}
              helpId="integrations.sentry.verdict_comments"
            />
            <Toggle
              label="Archive it in Sentry when nothing in the code explains it"
              checked={form.archiveNotActionable}
              onChange={(v) => set('archiveNotActionable', v)}
              disabled={disabled}
              helpId="integrations.sentry.archive_not_actionable"
            />
            <Input
              label="Assign issues that need a person to"
              placeholder="user:123, team:4 or an email"
              value={form.assignee}
              onChange={(e) => set('assignee', e.target.value)}
              disabled={disabled}
              helpId="integrations.sentry.assignee"
            />
          </div>
        </>
      ) : (
        <div className="space-y-2" data-testid="sentry-intake-saved">
          <Readout
            items={[
              ['File slow-page web vitals (Poor INP, LCP, CLS) as signals', onOff(form.webVitalsAsSignals)],
              ['Also file as signals: titles containing', form.titlePatterns.trim() || 'None'],
              ['Lowest level to file', form.minLevel || 'Every level'],
              ['Events before it is a bug', form.minEvents.trim() || 'No minimum'],
              ['Users before it is a bug', form.minUsers.trim() || 'No minimum'],
              ['Only these environments', form.environments.trim() || 'Every environment'],
            ]}
          />
          {minimum}
          <p className="text-xs font-medium text-fg">When a fix agent opens no pull request</p>
          <Readout
            items={[
              ['Say why on the Sentry issue, with a link to the report', onOff(form.verdictComments)],
              ['Archive it in Sentry when nothing in the code explains it', onOff(form.archiveNotActionable)],
              ['Assign issues that need a person to', form.assignee.trim() || 'Nobody'],
            ]}
          />
        </div>
      )}

      {error && <ErrorAlert title="Not saved" message={error} />}
      {canManage && (
        <div className="flex items-center gap-2">
          <Btn kind="save" onClick={() => void save()} disabled={saving} loading={saving}>
            Save Sentry intake
          </Btn>
          {saved && <span className="text-2xs text-fg-muted">Saved.</span>}
        </div>
      )}
    </div>
  )
}
