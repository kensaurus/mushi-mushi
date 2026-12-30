/**
 * FILE: apps/admin/src/components/personas/TestAccountsCard.tsx
 * PURPOSE: Whether a first-time user test may sign up (ADR 0073), per app and
 *          off by default: through the app's own test-account hook (it makes
 *          a throwaway account per visitor and deletes it), or, for an app that
 *          signs in on this Mushi, Mushi's own sign-in (operators only). Only an
 *          owner or admin changes it, from the console.
 *
 * Write: PUT /v1/admin/projects/:pid/test-accounts { mode, hookUrl?, rotateSecret? }
 *        The signing secret comes back once, when the hook is first set or the
 *        secret is replaced; the page keeps it until it is dismissed, so neither a reload
 *        of its data nor another persona hides it before it is copied.
 */

import { useId, useState } from 'react'
import { Btn, Callout, CodeValue, DisclosurePanel, Input } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { HelpNote } from '../ui/HelpNote'
import { StatusMark } from '../signal/StatusMark'
import type { TestAccountMode, TestAccountsSetting } from '../../lib/personas'

const MODE: Record<TestAccountMode, { word: string; meaning: string; now: string }> = {
  off: { word: 'Off', meaning: 'A test stops at your sign-up page.', now: 'Off: tests stop at sign-up' },
  hook: { word: "Your app's hook", meaning: 'Your app makes a throwaway account for each visitor and deletes it after the test.', now: "On: through your app's hook" },
  mushi: { word: "This Mushi Mushi's own sign-in", meaning: 'Operators only, for an app that signs in on this Mushi Mushi itself. Accounts are deleted after a day.', now: "On: Mushi Mushi's sign-in" },
}

const CREATE_EXAMPLE = `POST <your hook>
X-Mushi-Event: mushi.test_account.create
X-Mushi-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>

{ "event": "mushi.test_account.create", "project_id": "…", "run_id": "…",
  "visitor": 1, "expires_at": "2026-…Z", "persona": { "name": "…", "locale": "ja-JP" } | null }

→ 200 { "email": "…", "password": "…", "name": "…", "id": "…" }`

const EXPIRE_EXAMPLE = `POST <your hook>
X-Mushi-Event: mushi.test_account.expire
X-Mushi-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>

{ "event": "mushi.test_account.expire", "project_id": "…", "run_id": "…",
  "accounts": ["<id or email>", …] }`

/** What the setting does now, in the line that opens it. */
export const testAccountsNow = (setting: TestAccountsSetting) => MODE[setting.mode].now

export function TestAccountsCard({ projectId, setting, secret, leads = true, onSecret, onSaved }: {
  projectId: string
  setting: TestAccountsSetting
  /** A signing secret that is shown once. The page holds it until it is copied, so opening a persona does not lose it. */
  secret: string | null
  /** False below another task, whose button is the filled one. */
  leads?: boolean
  onSecret: (secret: string | null) => void
  onSaved: () => void
}) {
  const uid = useId()
  const [mode, setMode] = useState<TestAccountMode>(setting.mode)
  const [hookUrl, setHookUrl] = useState(setting.hookUrl ?? '')
  const [busy, setBusy] = useState<'save' | 'rotate' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const options = (['off', 'hook', ...(setting.canUseMushi || setting.mode === 'mushi' ? (['mushi'] as const) : [])] as TestAccountMode[])
  const urlTrim = hookUrl.trim()
  const urlOk = urlTrim === '' || /^https:\/\/[^\s/]+/i.test(urlTrim)
  const dirty = mode !== setting.mode || (mode === 'hook' && urlTrim !== (setting.hookUrl ?? ''))
  const needsUrl = mode === 'hook' && !urlTrim

  async function put(rotate: boolean) {
    setBusy(rotate ? 'rotate' : 'save')
    setError(null)
    setSaved(null)
    const body: { mode: TestAccountMode; hookUrl?: string | null; rotateSecret?: boolean } = { mode }
    if (mode === 'hook') body.hookUrl = urlTrim || null
    if (rotate) body.rotateSecret = true
    const res = await apiFetchMutate<{ mode: TestAccountMode; hookUrl: string | null; hasSecret: boolean; secret?: string }>(`/v1/admin/projects/${projectId}/test-accounts`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
    setBusy(null)
    if (!res.ok) {
      setError(res.error?.message ?? 'Nothing changed. Try again in a minute.')
      return
    }
    if (res.data?.secret) onSecret(res.data.secret)
    setSaved(rotate ? 'A new signing secret is set. The old one stops working now.' : res.data?.mode === 'off' ? 'Test accounts are off.' : 'Saved.')
    onSaved()
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="flex min-w-0 flex-col gap-4" data-testid="test-accounts">
      <h3 id={`${uid}-title`} className="section-title">
        Test accounts
      </h3>
      <p className="max-w-prose text-sm text-fg-secondary">Each visitor needs an account of its own to get past your sign-up page. Who makes it?</p>

      {setting.canChange ? (
        <div className="flex flex-col gap-3">
          <fieldset className="flex max-w-prose flex-col gap-1">
            <legend className="sr-only">How test accounts are made</legend>
            {options.map((m) => (
              <label key={m} className="flex min-h-11 cursor-pointer items-start gap-2.5 py-1.5 sm:min-h-0">
                <input type="radio" name={`${uid}-mode`} value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-1 h-4 w-4 shrink-0 accent-brand" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-fg">{MODE[m].word}</span>
                  <span className="block text-sm text-fg-secondary">{MODE[m].meaning}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {mode === 'hook' && (
            <Input
              id={`test-account-hook-${uid}`}
              label="Hook address"
              type="url"
              inputMode="url"
              value={hookUrl}
              onChange={(e) => setHookUrl(e.target.value)}
              placeholder="https://your-app.com/api/mushi-test-accounts"
              spellCheck={false}
              autoCapitalize="off"
              error={!urlOk ? 'Use an address that starts with https://' : undefined}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Btn kind="save" size="sm" variant={leads ? 'primary' : 'ghost'} onClick={() => void put(false)} loading={busy === 'save'} disabled={!dirty || !urlOk || needsUrl || busy != null}>
              Save
            </Btn>
            {setting.mode === 'hook' && setting.hasSecret && mode === 'hook' && (
              <Btn kind="save" glyph="plus" size="sm" variant="ghost" onClick={() => void put(true)} loading={busy === 'rotate'} disabled={busy != null || !urlOk || needsUrl}>
                Make a new signing secret
              </Btn>
            )}
            {needsUrl && <span className="text-2xs text-fg-muted">Add the hook address first.</span>}
            {saved && !error && <span className="text-2xs text-fg-secondary">{saved}</span>}
            {error && (
              <span role="alert" className="text-2xs text-danger">
                {error}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-0.5 text-sm">
          <p className="flex items-center gap-1.5 font-medium break-words text-fg">
            <StatusMark status={setting.mode === 'off' ? 'idle' : 'passed'} className="shrink-0" />
            {testAccountsNow(setting)}
            {setting.mode === 'hook' && setting.hookUrl ? ` (${setting.hookUrl})` : ''}
          </p>
          <p className="text-fg-secondary">Only an owner or admin of this app can change it.</p>
        </div>
      )}

      {secret && (
        <Callout tone="warn" label="Signing secret, shown once">
          <div className="flex flex-col gap-2">
            {/* Text walls round 3 regression: a secret shown once; the warning stays on screen. */}
            <p className="text-xs">Copy it into your hook now. You won’t see it again; make a new one if lost.</p>
            <CodeValue value={secret} tone="hash" />
            <Btn kind="quiet" size="sm" variant="ghost" className="self-start" onClick={() => onSecret(null)}>
              I copied it
            </Btn>
          </div>
        </Callout>
      )}

      <DisclosurePanel title="How the hook works">
        <div className="flex flex-col gap-2 text-xs text-fg-secondary">
          {/* Text walls round 3 regression: the instruction before the code stays on screen; the detail opens behind the (i). */}
          <HelpNote lead={<>Check the signature first, and answer within 8 seconds:</>} label="About the create call">
              When a test starts, Mushi Mushi asks your hook for one account per visitor. The signature is an HMAC-SHA256 of <code className="font-mono">{'"<t>.<body>"'}</code> with your signing secret.
            </HelpNote>
          <CodeValue multiline value={CREATE_EXAMPLE} />
          <p>When the test ends, Mushi Mushi asks the hook to delete its accounts, signed the same way:</p>
          <CodeValue multiline value={EXPIRE_EXAMPLE} />
          <ul className="list-disc space-y-0.5 pl-4">
            <li>
              Delete any account past its <code className="font-mono">expires_at</code> yourself too; the expire call is best effort.
            </li>
            <li>Mushi Mushi asks for at most 12 accounts an hour, and does not follow redirects.</li>
            <li>Make accounts that can do nothing outside a test: no payments, no real email.</li>
          </ul>
        </div>
      </DisclosurePanel>
    </section>
  )
}
