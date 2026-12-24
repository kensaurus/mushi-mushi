/**
 * FILE: apps/admin/src/components/inventory/CrawlerSettingsDrawer.tsx
 * PURPOSE: Change how the crawler and the live probes reach the app. A stored sign-in stays unless a person
 *          picks another: the form cannot show it, and saving used to ask for it again or, for a scripted
 *          login, remove it (2026-12-24).
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { url as urlValidator } from '../../lib/validators'
import { Drawer } from '../Drawer'
import { Btn, Checkbox, ErrorAlert, Input, SelectField, Textarea } from '../ui'

export interface CrawlerSettings {
  crawler_base_url: string | null
  crawler_auth: {
    type: string
    config: { name?: string | null; domain?: string | null; login_path?: string | null; has_value?: boolean; has_token?: boolean }
  } | null
  synthetic_monitor_enabled: boolean
  synthetic_monitor_allow_mutations: boolean
  synthetic_monitor_target_url: string | null
  synthetic_monitor_cadence_minutes: number
}

/** The stored sign-in by its kind, never its secret. */
export function authWords(auth: NonNullable<CrawlerSettings['crawler_auth']>): string {
  if (auth.type === 'cookie') return `Cookie${auth.config.name ? ` ${auth.config.name}` : ''}${auth.config.domain ? ` for ${auth.config.domain}` : ''}`
  if (auth.type === 'bearer') return 'Bearer token'
  if (auth.type === 'scripted') return `Scripted login${auth.config.login_path ? ` at ${auth.config.login_path}` : ''}`
  return auth.type
}

type SignIn = 'keep' | 'none' | 'cookie' | 'bearer'

const optionalUrl = urlValidator({ optional: true })
const wrongUrl = (v: string) => (v.trim() ? (optionalUrl(v.trim())?.message ?? null) : null)

export function CrawlerSettingsDrawer({ path, settings: s, onSaved, onClose }: { path: string; settings: CrawlerSettings; onSaved: () => void; onClose: () => void }) {
  const toast = useToast()
  const [address, setAddress] = useState(s.crawler_base_url ?? '')
  const [signIn, setSignIn] = useState<SignIn>(s.crawler_auth ? 'keep' : 'none')
  const [name, setName] = useState(s.crawler_auth?.config.name ?? '')
  const [domain, setDomain] = useState(s.crawler_auth?.config.domain ?? '')
  const [secret, setSecret] = useState('')
  const [probes, setProbes] = useState(s.synthetic_monitor_enabled)
  const [changes, setChanges] = useState(s.synthetic_monitor_allow_mutations)
  const [target, setTarget] = useState(s.synthetic_monitor_target_url ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    if (signIn === 'cookie' && !name.trim()) return setError('The cookie needs its name.')
    if ((signIn === 'cookie' || signIn === 'bearer') && !secret.trim()) return setError(signIn === 'cookie' ? 'The cookie needs its value.' : 'Paste the bearer token.')
    setSaving(true)
    setError(null)
    const res = await apiFetch(path, {
      method: 'PATCH',
      body: JSON.stringify({
        crawler_base_url: address.trim() || null,
        synthetic_monitor_enabled: probes,
        synthetic_monitor_allow_mutations: probes && changes,
        synthetic_monitor_target_url: target.trim() || null,
        // Left out, the server keeps the one it has.
        ...(signIn === 'keep' ? {} : {
          crawler_auth_config: signIn === 'none' ? null
            : signIn === 'cookie' ? { type: 'cookie', config: { name: name.trim(), value: secret.trim(), ...(domain.trim() ? { domain: domain.trim() } : {}) } }
            : { type: 'bearer', config: { token: secret.trim() } },
        }),
      }),
    })
    setSaving(false)
    if (!res.ok) return setError(res.error?.message ?? 'The settings were not saved. Try again.')
    toast.success('Crawler settings saved', 'Press Crawl the app to use them now.')
    onSaved()
  }

  return (
    <Drawer padded open onClose={onClose} title="Crawler and live probes" width="md">
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="flex flex-col gap-1">
          <Input label="Address the crawler opens" type="url" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://staging.your-app.com" error={wrongUrl(address) ?? undefined} />
          <p className="text-fg-secondary">Empty: the address in your map file.</p>
        </div>

        <SelectField label="Sign-in" value={signIn} onChange={(e) => { setSignIn(e.target.value as SignIn); setSecret('') }}>
          {s.crawler_auth ? <option value="keep">Keep the stored one: {authWords(s.crawler_auth)}</option> : null}
          <option value="none">None, public pages only</option>
          <option value="cookie">Cookie</option>
          <option value="bearer">Bearer token</option>
        </SelectField>
        {signIn === 'cookie' ? (
          <>
            <Input label="Cookie name" value={name} onChange={(e) => setName(e.target.value)} placeholder="sb-access-token" autoComplete="off" />
            <Input label="Domain (optional)" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder=".your-app.com" autoComplete="off" />
          </>
        ) : null}
        {signIn === 'cookie' || signIn === 'bearer' ? (
          <div className="flex flex-col gap-1">
            <Textarea label={signIn === 'cookie' ? 'Cookie value' : 'Token'} rows={2} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" spellCheck={false} />
            <p className="text-fg">Stored in plain text in the project’s settings. Use a test account made for this.</p>
          </div>
        ) : null}

        <Checkbox label="Run live probes: each action’s API, every 15 minutes" checked={probes} onChange={(on) => { setProbes(on); if (!on) setChanges(false) }} />
        {probes ? (
          <>
            <Input label="Address the probes call (optional)" type="url" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="https://test.your-app.com" error={wrongUrl(target) ?? undefined} />
            <div className="flex flex-col gap-1">
              <Checkbox label="Let probes change data (POST, PUT, PATCH, DELETE)" checked={changes} onChange={setChanges} />
              <p className="text-fg">Only for a test environment where losing data is fine. Without it, probes only read.</p>
            </div>
          </>
        ) : null}

        {error ? <ErrorAlert message={error} /> : null}
        <div>
          <Btn kind="save" type="submit" size="sm" variant="primary" loading={saving} disabled={saving || wrongUrl(address) !== null || wrongUrl(target) !== null}>
            Save
          </Btn>
        </div>
      </form>
    </Drawer>
  )
}
