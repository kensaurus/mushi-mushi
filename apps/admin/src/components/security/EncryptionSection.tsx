/**
 * FILE: apps/admin/src/components/security/EncryptionSection.tsx
 * PURPOSE: Security › Encryption (ADR 0136): is this app ready for post-quantum encryption, layer
 *          by layer. Each row: one status word, the layer, one sentence, "Copy fix prompt" when
 *          there is something to do, and "Check it yourself". Mushi Mushi checks and explains; it
 *          never encrypts, proxies, rotates keys or changes a setting. Not part of "Ready to ship?".
 *
 * Data: GET  /v1/admin/projects/:id/pq-readiness
 *       POST /v1/admin/projects/:id/pq-readiness/run   (owner or admin, 6/h)
 */

import { useEffect, useState } from 'react'
import { Btn, Section } from '../ui'
import { Details } from '../ui/Details'
import { StatusWord } from '../ui/StatusWord'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { LIVE_RUN_POLL_MS } from '../../lib/useFocusRefresh'
import { HelpNote } from '../ui/HelpNote'
import { pqRows, pqSummary, type PqReadinessResponse } from '../../lib/pqReadinessView'

/** After Check now, refresh until the new result lands, at most this long. */
const RUN_WATCH_MS = 120_000

/** "2026-12-09 05:40 UTC". */
function whenChecked(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

/**
 * The server's long partial-read sentences, short: "Not checked fully: Mushi Mushi read 80 files (its
 * limit) and found no certificate pin in them." → "80 files read (its limit) · none found".
 * The row's status word already says Not checked. Null keeps the sentence as it is.
 * @internal Exported for tests.
 */
export function compactPqSentence(sentence: string): string | null {
  const partial = /^Not checked fully: Mushi Mushi read (\d+ files?) \(its limit\) and found no .+ in them\.$/.exec(sentence)
  if (partial) return `${partial[1]} read (its limit) · none found`
  if (/^Not checked: this app declares no site address, so there is no site to test\.$/.test(sentence)) return 'Not checked: no site address declared'
  return null
}

export function EncryptionSection({ projectId, data, reload, now = () => new Date() }: { projectId: string | null; data: PqReadinessResponse | null; reload: () => void; now?: () => Date }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const { canEditProject, projectRole } = useEntitlements()
  const mayRun = mayManageActiveOrg(projectRole)
  // The checkedAt shown when Check now was pressed: a different one is the new result (no clock compare).
  const [runningFrom, setRunningFrom] = useState<{ checkedAt: string | null } | null>(null)
  const checkedAt = data?.checkedAt ?? null
  const landed = runningFrom != null && checkedAt !== runningFrom.checkedAt

  useEffect(() => {
    if (runningFrom == null) return
    if (landed) {
      setRunningFrom(null)
      return
    }
    const poll = setInterval(() => {
      if (document.visibilityState !== 'hidden') reload()
    }, LIVE_RUN_POLL_MS)
    const stop = setTimeout(() => setRunningFrom(null), RUN_WATCH_MS)
    return () => {
      clearInterval(poll)
      clearTimeout(stop)
    }
  }, [runningFrom, landed, reload])

  if (!projectId || !data) return null
  if (!Array.isArray(data.layers)) {
    return (
      <div className="flex flex-col gap-4" data-testid="encryption-section">
        <Section title="Encryption">
          <p className="text-sm text-fg-secondary">This server doesn&apos;t have this check yet. Update it to see the result.</p>
        </Section>
      </div>
    )
  }
  const running = runningFrom != null && !landed
  const rows = pqRows(data, { now: now(), running })

  const checkNow = async () => {
    setBusy(true)
    // The route is a literal so check:surface-parity can follow it.
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/pq-readiness/run`, { method: 'POST', body: '{}' })
    setBusy(false)
    if (res.ok) {
      setRunningFrom({ checkedAt })
      toast.success('Checking each layer now', 'The result appears here in a minute.')
    } else toast.error(res.error?.message ?? 'The check could not start.')
    reload()
  }

  return (
    <div className="flex flex-col gap-4" data-testid="encryption-section">
      <Section
        title="Encryption"
        action={
          !mayRun ? (canEditProject ? <span className="text-sm text-fg-secondary">An owner or admin can run it.</span> : undefined) : <Btn kind="run" size="sm" variant={checkedAt ? 'ghost' : 'primary'} onClick={() => void checkNow()} disabled={busy || running} aria-busy={busy || running || undefined} data-testid="encryption-check-now">
            Check now
          </Btn>
        }
      >
        {/* Text walls round 3: one (i), not two stacked. */}
        <HelpNote>
          <p>
            Mushi Mushi checks each layer of this app for the move to post-quantum encryption and says what to do. It changes nothing in your app or your accounts.
          </p>
          <p className="mt-1">
            Nothing here is urgent: US agencies said on 2 December 2026 that recent reports are no immediate threat, and NIST retires today&apos;s key exchange and signatures after 2030.
          </p>
        </HelpNote>
        <p className="mt-3 text-sm font-medium text-fg" data-testid="encryption-summary">
          {pqSummary(rows)}
          {checkedAt ? <span className="font-normal text-fg-secondary"> Last checked {whenChecked(checkedAt)}.</span> : null}
        </p>
        <ul className="mt-2 divide-y divide-rule-subtle" data-testid="encryption-rows">
          {rows.map((r) => {
            const actions = (
              <div className="mt-1.5 flex flex-wrap items-start gap-x-4 gap-y-1">
                {r.prompt && <CopyPromptButton text={r.prompt} testId="encryption-copy-prompt" />}
                {r.places.length > 0 && (
                  <Details summary={r.places.length === 1 ? 'Where: 1 place' : `Where: ${r.places.length} places`} testId="encryption-places">
                    <ul className="list-disc pl-5 text-fg-secondary">
                      {r.places.map((p, i) => <li key={i} className="wrap-anywhere">{p}</li>)}
                    </ul>
                  </Details>
                )}
                <Details summary="Check it yourself" testId="encryption-manual">
                  <ol className="list-decimal pl-5 text-fg-secondary">
                    {r.steps.map((s, i) => <li key={i} className="wrap-anywhere">{s}</li>)}
                  </ol>
                </Details>
              </div>
            )
            const short = compactPqSentence(r.sentence)
            // A partial read keeps its reason on screen, short (T6); the server's full sentence is the
            // tooltip and the screen-reader text (text walls round 4).
            const sentence = (
              <p className="mt-0.5 text-sm text-fg-secondary wrap-anywhere" data-testid="encryption-sentence" title={short ? r.sentence : undefined}>
                {short ? (
                  <>
                    <span aria-hidden>{short}</span>
                    <span className="sr-only">{r.sentence}</span>
                  </>
                ) : (
                  r.sentence
                )}
              </p>
            )
            // Text walls round 3: an OK layer is one line (its mark and name); what was found opens
            // under it. A layer that needs you or was not checked keeps its one-line reason on screen.
            return (
              <li key={r.ids.join('|')} className="py-2.5 first:pt-1 last:pb-0" data-testid="encryption-row" data-layer={r.ids.join(' ')}>
                {r.word === 'ok' ? (
                  <details className="group">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 [&::-webkit-details-marker]:hidden">
                      <StatusWord state={r.word} />
                      <span className="text-sm font-medium text-fg">{r.label}</span>
                      <span className="text-2xs text-fg-faint group-open:rotate-90 motion-safe:transition-transform" aria-hidden="true">›</span>
                    </summary>
                    {sentence}
                    {actions}
                  </details>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <StatusWord state={r.word} />
                      <span className="text-sm font-medium text-fg">{r.label}</span>
                    </div>
                    {sentence}
                    {actions}
                  </>
                )}
              </li>
            )
          })}
        </ul>
      </Section>
    </div>
  )
}
