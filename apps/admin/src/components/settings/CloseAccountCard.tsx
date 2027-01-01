/**
 * FILE: apps/admin/src/components/settings/CloseAccountCard.tsx
 * PURPOSE: Close your own account (api/routes/account-close.ts). One quiet row; what would be
 *          deleted is read only when the dialog opens. The dialog says what goes and what stays,
 *          offers "Download my data first", and needs the account's email typed. When something
 *          blocks it, it says what to do instead of offering the button.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../lib/auth'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, Input } from '../ui'
import { SettingsList, SettingsRow } from './SettingsRow'

interface ClosePreview {
  apps: Array<{ id: string; name: string }>
  reports: number
  teams_deleted: number
  teams_left: Array<{ name: string; members_staying: number }>
  /** Teams that stay but lose something that was yours (a worker, your own AI key). */
  teams_losing?: Array<{ name: string; lines: string[] }>
  blockers: Array<{ code: string; message: string }>
  /** Absent on a server from before these fields; then nothing changes. */
  hosted?: boolean
  sends_email?: boolean
}

const CLOSE = '/v1/admin/me/close'
const EXPORT = '/v1/admin/me/export'
/** Each answer deletes at least one app, so this is only a stop for a server that never finishes. */
const MAX_ROUNDS = 200

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Said only when the server knows: one from before the field says nothing about an email. */
const emailNote = (sent: boolean | undefined) => {
  if (sent === undefined) return undefined
  return sent ? 'We sent you a confirmation email.' : 'This server could not send a confirmation email. This message is your only confirmation.'
}

/**
 * Every app only this person can open, page by page, as one JSON file. Answers what went wrong, or null.
 * With `appId`: nothing is saved when that app is not among them, so no file looks complete and is not.
 */
export async function downloadData(appId?: string): Promise<string | null> {
  const head = await apiFetch<{ account: unknown; notices?: unknown; apps: Array<{ id: string; name: string }> }>(EXPORT, { scope: 'none' })
  if (!head.ok || !head.data) return head.error?.message ?? 'Try again in a minute.'
  if (appId && !head.data.apps.some((a) => a.id === appId)) {
    return 'Your team has other members, and this download only covers apps nobody else can open. Ask us for a copy under Support on this page before you change the plan.'
  }
  const apps: unknown[] = []
  for (const app of head.data.apps) {
    const all = { ...app, reports: [] as unknown[], comments: [] as unknown[], screenshots: [] as unknown[] }
    let after: string | null = ''
    while (after !== null) {
      const page: { ok: boolean; data?: { reports: unknown[]; comments: unknown[]; screenshots: unknown[]; next: string | null }; error?: { message?: string } } =
        await apiFetch(`${EXPORT}?app=${app.id}${after ? `&after=${after}` : ''}`, { scope: 'none' })
      if (!page.ok || !page.data) return page.error?.message ?? 'Try again in a minute.'
      all.reports.push(...page.data.reports)
      all.comments.push(...page.data.comments)
      all.screenshots.push(...page.data.screenshots)
      after = page.data.next
    }
    apps.push(all)
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify({ account: head.data.account, notices: head.data.notices, apps }, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'mushi-mushi-data.json'
  a.click()
  URL.revokeObjectURL(url)
  return null
}

export function CloseAccountCard({ id }: { id?: string }) {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const toast = useToast()
  const [preview, setPreview] = useState<ClosePreview | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState<'reading' | 'downloading' | 'closing' | null>(null)
  const email = user?.email ?? ''

  const open = async () => {
    setBusy('reading')
    const res = await apiFetch<ClosePreview>(CLOSE, { scope: 'none' })
    setBusy(null)
    if (!res.ok || !res.data) return toast.error('Could not check your account', res.error?.message)
    setTyped('')
    setPreview(res.data)
  }

  const download = async () => {
    setBusy('downloading')
    const problem = await downloadData().catch(() => 'Check your connection and try again.')
    setBusy(null)
    if (problem) toast.error('Could not download your data', problem)
    else toast.success('Download started', 'Screenshot links in the file work for one hour.')
  }

  const close = async () => {
    setBusy('closing')
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const res = await apiFetch<{ closed: boolean; email_sent?: boolean }>(CLOSE, { method: 'POST', scope: 'none', body: JSON.stringify({ confirm_email: typed.trim() }) })
      if (res.ok && res.data?.closed) {
        toast.success('Your account is closed', emailNote(res.data.email_sent))
        if (await signOut()) navigate('/login', { replace: true })
        else setBusy(null)
        return
      }
      if (!res.ok) {
        toast.error('Your account is not closed yet', res.error?.message)
        break
      }
    }
    setBusy(null)
    setPreview(null)
  }

  const blocked = (preview?.blockers.length ?? 0) > 0
  return (
    <div data-testid="close-account-card">
      <SettingsList id={id} title="Your account">
        <SettingsRow
          title="Close your account"
          purpose="Deletes your sign-in and the apps only you can open."
          action={
            <Btn kind="destructive" size="sm" variant="ghost" loading={busy === 'reading'} onClick={() => void open()}>
              Close account…
            </Btn>
          }
        />
      </SettingsList>
      {preview && blocked && (
        <ConfirmDialog
          title="Your account can't be closed yet"
          details={<ul className="space-y-1">{preview.blockers.map((b) => <li key={b.code}>{b.message}</li>)}</ul>}
          confirmLabel="OK"
          cancelLabel="Back"
          onConfirm={() => setPreview(null)}
          onCancel={() => setPreview(null)}
        />
      )}
      {preview && !blocked && (
        <ConfirmDialog
          title="Close your account?"
          body="This happens at once and cannot be undone."
          details={
            <ul className="list-disc space-y-1 pl-4">
              <li>
                Deleted: your sign-in, {count(preview.apps.length, 'app')}
                {preview.apps.length > 0 && ` (${preview.apps.map((a) => a.name).join(', ')})`} and {count(preview.reports, 'report')}.
              </li>
              {preview.teams_left.map((t) => (
                <li key={t.name}>
                  You leave {t.name}. {count(t.members_staying, 'other member stays', 'other members stay')}, and its apps keep working.
                </li>
              ))}
              {(preview.teams_losing ?? []).map((t) => (
                <li key={`losing-${t.name}`}>
                  {t.name}: {t.lines.join(' ')} {preview.sends_email === false ? 'This server sends no email, so tell its owners yourself.' : 'Its owners get one email about it.'}
                </li>
              ))}
              {preview.hosted !== false && <li>Invoices are kept as tax law requires.</li>}
            </ul>
          }
          confirmLabel="Close account"
          tone="danger"
          confirmKind="destructive"
          loading={busy === 'closing'}
          confirmDisabled={busy !== null || !email || typed.trim().toLowerCase() !== email.toLowerCase()}
          onConfirm={close}
          onCancel={() => setPreview(null)}
        >
          <Btn kind="bring" glyph="download" size="sm" variant="ghost" loading={busy === 'downloading'} disabled={busy === 'closing'} onClick={() => void download()}>
            Download my data first
          </Btn>
          <Input id="close-account-email" label={`Type ${email} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" disabled={busy === 'closing'} />
        </ConfirmDialog>
      )}
    </div>
  )
}
