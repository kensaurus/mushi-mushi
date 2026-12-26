/**
 * FILE: apps/admin/src/components/pipeline/WorkerKeyForm.tsx
 * PURPOSE: "Create a worker key": the apps a local worker may serve, a label
 *          and how long the key lives, then the key once, with the install
 *          command that reads it from stdin. The key (scope worker:run) can
 *          take reports and record their fixes; it cannot merge, change
 *          settings or read keys. After its expiry it is refused like a
 *          revoked key.
 */

import { useMemo, useState } from 'react'
import { SecretArea } from '../ui/SecretArea'
import { Btn, Callout, Checkbox, CodeValue, Input, SelectField } from '../ui'
import { createWorkerKey, WORKER_KEY_LIFETIMES } from '../../lib/workers'
import { usePageData } from '../../lib/usePageData'
import { HelpNote } from '../ui/HelpNote'
import { consoleDate } from '../../lib/format'
import { docsUrl } from '../../lib/docsUrl'
import { cliCommand } from '../../lib/cliSetupCommands'
import { useMayChangeApps } from './useMayChangeApps'

interface Props {
  projects: Array<{ id: string; name: string }>
  onCreated?: () => void
}

/** The default lifetime: a month, so a forgotten key stops working by itself. */
const DEFAULT_DAYS = 30

/**
 * Every app the person may change (the server makes no key for an app they only view), with the page's own first: one machine usually
 * fixes several apps. On an app's page the form used to list only that app, so a
 * key for a multi-app machine meant finding "All apps" first (P4, 2026-12-04).
 */
function workerKeyApps(
  page: Array<{ id: string; name: string }>,
  all: Array<{ id: string; name: string }> | undefined,
): Array<{ id: string; name: string }> {
  const seen = new Set(page.map((p) => p.id))
  return [...page, ...(all ?? []).filter((p) => !seen.has(p.id)).sort((a, b) => a.name.localeCompare(b.name))]
}

/** The apps a worker key can name; none = this person cannot make one, so nothing offers it. */
export function useWorkerKeyApps(pageProjects: Array<{ id: string; name: string }>): Array<{ id: string; name: string }> {
  const { data: allPayload } = usePageData<{ projects?: Array<{ id: string; name: string }> }>('/v1/admin/projects?view=switcher')
  const mayChange = useMayChangeApps()
  return useMemo(() => workerKeyApps(pageProjects, allPayload?.projects).filter((p) => mayChange(p.id)), [pageProjects, allPayload, mayChange])
}

export function WorkerKeyForm({ projects: pageProjects, onCreated }: Props) {
  const projects = useWorkerKeyApps(pageProjects)
  const [picked, setPicked] = useState<Set<string>>(() => new Set(pageProjects.length === 1 ? [pageProjects[0]!.id] : []))
  // An app that turned out to be view only is off the list, so it is not sent either.
  const chosen = useMemo(() => new Set(projects.filter((p) => picked.has(p.id)).map((p) => p.id)), [projects, picked])
  const [label, setLabel] = useState('')
  const [days, setDays] = useState<number | null>(DEFAULT_DAYS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<{ key: string; expiresAt: string | null } | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    const res = await createWorkerKey([...chosen], label.trim() || 'host', days)
    setBusy(false)
    if (!res.ok) {
      setError(res.message)
      return
    }
    setCreated({ key: res.key, expiresAt: res.expiresAt })
    onCreated?.()
  }

  if (created) {
    return (
      <div className="space-y-2" data-testid="worker-key-created">
        <Callout tone="warn" label="Shown once">
          Copy this key now. Mushi Mushi keeps only its hash, so it cannot show it again.
        </Callout>
        <SecretArea><CodeValue value={created.key} /></SecretArea>
        <p className="text-xs text-fg-muted" data-testid="worker-key-expiry">
          {created.expiresAt ? `Stops working ${consoleDate(created.expiresAt, { time: true })}.` : 'Works until you revoke it.'}
        </p>
        {/* The setup step is a visible line; why stdin sits in the (i) (text walls round 3, regression fix). */}
        <HelpNote lead={<>On the machine, paste it into the install:</>} className="text-xs text-fg-secondary">The install reads the key from stdin, so it stays out of your shell history.</HelpNote>
        <CodeValue value={cliCommand('mushi worker install --key-stdin --lane my-app --project <app id> --repo-dir ~/src/my-app')} className="w-full" />
        <p className="text-xs text-fg-secondary" data-testid="worker-key-replace">
          A machine that already works needs only the new key, not the install:{' '}
          <a href={docsUrl('/admin/pipeline#when-a-worker-key-ends')} target="_blank" rel="noreferrer" className="font-medium underline">how to replace a key</a>
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2" data-testid="worker-key-form">
      <p className="text-xs text-fg-muted">The apps this worker may fix (tick every app this machine should work on):</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {projects.map((p) => (
          <Checkbox
            key={p.id}
            label={p.name}
            checked={chosen.has(p.id)}
            onChange={(on) =>
              setPicked((prev) => {
                const next = new Set(prev)
                if (on) next.add(p.id)
                else next.delete(p.id)
                return next
              })
            }
          />
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <Input id="worker-key-label-input" label="Machine name" placeholder="for example: office-pc" value={label} maxLength={48} onChange={(e) => setLabel(e.target.value)} data-testid="worker-key-label" />
        </div>
        <div className="basis-40">
          <SelectField
            id="worker-key-expiry-input"
            label="Expires in"
            value={days == null ? 'never' : String(days)}
            onChange={(e) => setDays(e.target.value === 'never' ? null : Number(e.target.value))}
            data-testid="worker-key-expires"
          >
            {WORKER_KEY_LIFETIMES.map((l) => (
              <option key={l.label} value={l.days == null ? 'never' : String(l.days)}>
                {l.label}
              </option>
            ))}
          </SelectField>
        </div>
        <Btn kind="save" glyph="plus" size="sm" variant="primary" loading={busy} disabled={chosen.size === 0} onClick={() => void submit()} data-testid="worker-key-create">
          Create worker key
        </Btn>
      </div>
      {error && (
        <p className="text-xs text-danger-foreground" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
