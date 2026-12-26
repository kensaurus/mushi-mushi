/**
 * FILE: apps/admin/src/components/security/LiveTestSettings.tsx
 * PURPOSE: Security's live-test setup: on or off, the publishable key when Mushi can't read it,
 *          and the test logins (kept in Vault). Lives in Settings › Security since r13 (one job
 *          per view: setup is not on the status page). Security's History view shows one line
 *          about it and links here.
 */

import { useState } from 'react'
import { Btn, Input, Toggle } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { useEntitlements } from '../../lib/useEntitlements'
import { SettingsList, SettingsRow, SettingValue } from '../settings/SettingsRow'
import { liveTestsLine, type SecurityCheckResponse } from '../../lib/securityCheckView'

export function LiveTestSettings({ projectId, settings, summary, onSaved }: { projectId: string; settings: NonNullable<SecurityCheckResponse['settings']>; summary: NonNullable<SecurityCheckResponse['lastRun']>['summary']; onSaved: () => void }) {
  const toast = useToast()
  // A viewer reads what is set; the server takes changes from everyone else.
  const { canEditProject } = useEntitlements()
  const [publicKey, setPublicKey] = useState('')
  const [a, setA] = useState({ email: '', password: '' })
  const [b, setB] = useState({ email: '', password: '' })
  const [saving, setSaving] = useState(false)

  const save = async (body: Record<string, unknown>, done: string) => {
    setSaving(true)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/security-check/settings`, { method: 'PUT', body: JSON.stringify(body) })
    setSaving(false)
    if (res.ok) {
      toast.success(done)
      onSaved()
    } else toast.error(res.error?.message ?? 'Could not save.')
  }

  return (
    <SettingsList title="Live tests" id="live-tests">
      <SettingsRow
        title="Run live tests on my connected project"
        purpose={<span data-testid="security-live-tests">{liveTestsLine(settings, summary)}</span>}
        note={
          !settings.publicKeySet && summary?.liveTests?.problem ? (
            <span className="text-warn" data-testid="security-key-problem">{summary.liveTests.problem}</span>
          ) : undefined
        }
        action={
          canEditProject ? (
            <Toggle
              label={settings.liveTests ? 'On' : 'Off'}
              ariaLabel="Run live tests on my connected project"
              checked={settings.liveTests}
              disabled={saving}
              onChange={(v) => save({ liveTests: v }, v ? 'Live tests are on.' : 'Live tests are off. Findings can no longer be proven or closed by a live test.')}
            />
          ) : (
            <SettingValue>{settings.liveTests ? 'On' : 'Off'}</SettingValue>
          )
        }
      />
      {canEditProject ? null : (
        <>
          <SettingsRow title="Publishable (anon) key" purpose="Only if Mushi Mushi can't read it." action={<SettingValue>{settings.publicKeySet ? 'Saved' : 'Not set'}</SettingValue>} />
          <SettingsRow
            title="Test logins"
            tag="Test accounts only, never real ones"
            purpose="The accounts Mushi Mushi signs in as, to check what one signed-in user can read of another."
            action={<SettingValue>{settings.testLoginsSet ? 'Accounts A and B saved' : settings.testLoginASet ? 'Account A saved' : 'Not set'}</SettingValue>}
          />
        </>
      )}
      {canEditProject ? <>
      <SettingsRow title="Publishable (anon) key" purpose="Only if Mushi Mushi can't read it.">
        <div className="flex items-center gap-2">
          <Input containerClassName="min-w-0 flex-1" aria-label="Publishable (anon) key, if Mushi Mushi can't read it" value={publicKey} onChange={(e) => setPublicKey(e.target.value)} placeholder="sb_publishable_…" />
          <Btn kind="save" size="sm" variant="ghost" disabled={saving || !publicKey.trim()} onClick={() => save({ publicKey: publicKey.trim() }, 'Public key saved.').then(() => setPublicKey(''))}>
            Save key
          </Btn>
        </div>
      </SettingsRow>
      <SettingsRow
        title="Test logins"
        tag="Test accounts only, never real ones"
        purpose="Account A is the login Mushi Mushi signs in as, for example to send endpoint probes. Add account B to also check whether one signed-in user can read another user's rows; B needs at least one row of its own. Use test accounts, never real ones. The logins are kept in Vault."
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <Input label="Account A email" value={a.email} onChange={(e) => setA({ ...a, email: e.target.value })} autoComplete="off" />
          <Input label="Account A password" type="password" value={a.password} onChange={(e) => setA({ ...a, password: e.target.value })} autoComplete="new-password" />
          <Input label="Account B email (optional)" value={b.email} onChange={(e) => setB({ ...b, email: e.target.value })} autoComplete="off" />
          <Input label="Account B password (optional)" type="password" value={b.password} onChange={(e) => setB({ ...b, password: e.target.value })} autoComplete="new-password" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Btn kind="save" size="sm" variant="ghost" disabled={saving || !a.email || !a.password || !b.email !== !b.password} onClick={() => save({ testLogins: b.email ? { a, b } : { a } }, b.email ? 'Test logins saved.' : 'Test login A saved. Add account B to check one user reading another.').then(() => { setA({ email: '', password: '' }); setB({ email: '', password: '' }) })}>
            Save test logins
          </Btn>
          {(settings.testLoginsSet || settings.testLoginASet) && (
            <Btn kind="destructive" size="sm" variant="ghost" disabled={saving} onClick={() => save({ testLogins: null }, 'Test logins removed.')}>
              Remove test logins
            </Btn>
          )}
        </div>
      </SettingsRow>
      </> : null}
      {settings.rulesOff.length > 0 && (
        <SettingsRow
          title="Rules turned off"
          purpose="A rule turned off never closes a finding."
          below={
            <div className="max-w-reading text-sm text-fg-secondary" data-testid="security-rules-off">
              {settings.rulesOff.map((r) => `${r.ruleId}${r.reason ? ` (${r.reason})` : ''}`).join(', ')}
            </div>
          }
        />
      )}
    </SettingsList>
  )
}
