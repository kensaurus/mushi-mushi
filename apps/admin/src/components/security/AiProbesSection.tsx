/**
 * AiProbesSection — "Endpoint probes" on /security (ADR 0107).
 *
 * Mushi sends a fixed set of prompt-injection messages to the app's own model
 * endpoint and grades each reply with code. One step at a time, one main
 * action each:
 *   1. Set up: the endpoint address (and, under "How Mushi calls it", the
 *      request body, where the answer is, and whether to sign in as the
 *      saved test login).
 *   2. Prove you own the host: a verified sign-in domain or the connected
 *      Supabase project count at once; otherwise a DNS record or a file.
 *   3. Agree: what is sent, how often, and what it can cost. Only a person
 *      in the console can agree; then "Run probes".
 *   4. The result: what got through (filed as findings under To fix), what
 *      needs you to read, what held, and what did not run and why.
 *
 * Data: GET    /v1/admin/projects/:id/ai-probes
 *       PUT    /v1/admin/projects/:id/ai-probes/target
 *       DELETE /v1/admin/projects/:id/ai-probes/target
 *       POST   /v1/admin/projects/:id/ai-probes/verify
 *       POST   /v1/admin/projects/:id/ai-probes/run   { consent? }
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, Checkbox, CodeValue, Input, Section, SelectField, Textarea } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import {
  OUTCOME_LABEL,
  PROOF_LABEL,
  budgetLine,
  groupResults,
  probeLabel,
  probeStatusLine,
  probeStep,
  type AiProbesResponse,
  type ProbeResultView,
} from '../../lib/aiProbesView'

export function AiProbesSection({ projectId, data, reload, onRunStarted }: { projectId: string | null; data: AiProbesResponse | null; reload: () => void; onRunStarted?: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  if (!projectId || !data || !data.available) return null
  const path = `/v1/admin/projects/${projectId}/ai-probes`
  const step = probeStep(data)
  const status = probeStatusLine(data)
  const t = data.target ?? null

  const save = async (body: Record<string, unknown>) => {
    setBusy('save')
    const res = await apiFetchMutate(`${path}/target`, { method: 'PUT', body: JSON.stringify(body) })
    setBusy(null)
    if (res.ok) {
      toast.success('Endpoint saved', t && t.endpointUrl !== body.endpointUrl ? 'A new address needs proof and your agreement again.' : 'Next: prove you own it.')
      setEditing(false)
    } else toast.error(res.error?.message ?? 'Could not save the endpoint.')
    reload()
  }

  const verify = async () => {
    setBusy('verify')
    const res = await apiFetchMutate<{ ok: boolean; proof?: string; error?: string }>(`${path}/verify`, { method: 'POST', body: '{}' })
    setBusy(null)
    if (!res.ok) toast.error(res.error?.message ?? 'The ownership check could not run.')
    else if (res.data?.ok) toast.success('Ownership confirmed', `Proved by ${PROOF_LABEL[res.data.proof as keyof typeof PROOF_LABEL] ?? res.data.proof}.`)
    else toast.error('Not confirmed yet', res.data?.error ?? 'Add the DNS record or the file, then check again.')
    reload()
  }

  const run = async (consent: boolean) => {
    setBusy('run')
    const res = await apiFetchMutate(`${path}/run`, { method: 'POST', body: JSON.stringify(consent ? { consent: true } : {}) })
    setBusy(null)
    if (res.ok) {
      onRunStarted?.()
      toast.success('Probing now', 'The result appears here in a minute.')
    } else toast.error(res.error?.message ?? 'The probes could not start.')
    reload()
  }

  // A marker turns the leak probes from "can't tell" into a fact; getting one keeps the proof and the agreement.
  const getMarker = async () => {
    if (!t) return
    setBusy('marker')
    const res = await apiFetchMutate(`${path}/target`, { method: 'PUT', body: JSON.stringify({ endpointUrl: t.endpointUrl, marker: 'new' }) })
    setBusy(null)
    if (res.ok) toast.success('Marker ready', 'Put it in your system prompt, then run the probes again.')
    else toast.error(res.error?.message ?? 'Could not make a marker.')
    reload()
  }

  const remove = async () => {
    setBusy('remove')
    const res = await apiFetchMutate(`${path}/target`, { method: 'DELETE' })
    setBusy(null)
    if (res.ok) toast.success('Endpoint removed', 'Mushi sends it nothing more.')
    else toast.error(res.error?.message ?? 'Could not remove the endpoint.')
    reload()
  }

  return (
    <div id="endpoint-probes" className="flex flex-col gap-4" data-testid="ai-probes-section">
      <Section title="Endpoint probes">
        <p className="text-sm text-fg-secondary">
          Mushi sends your model endpoint {data.budget?.runSize ?? 13} fixed messages that try to take it over, and checks each reply with code. No AI decides a result.
        </p>
        <div className="mt-2">
          <Callout tone={status.tone} label="Probes">
            <span data-testid="ai-probes-status">{status.text}</span>
          </Callout>
        </div>

        {(step === 'set_up' || editing) && (
          <TargetForm data={data} busy={busy === 'save'} onSave={save} onCancel={t ? () => setEditing(false) : undefined} />
        )}

        {t && !editing && (
          <div className="mt-3 text-sm" data-testid="ai-probes-target">
            <p className="text-fg-secondary">
              Endpoint: <span className="font-mono text-fg">{t.endpointUrl}</span>
              {t.authMode === 'test_login' ? ' (as your test login)' : ''}.{' '}
              <button type="button" className={`font-medium ${LINK_ACCENT}`} onClick={() => setEditing(true)}>
                Change
              </button>
            </p>
            {t.proof && <p className="mt-1 text-fg-secondary">Yours: proved by {PROOF_LABEL[t.proof]}.</p>}
            {t.marker && (
              <p className="mt-1 text-fg-secondary" data-testid="ai-probes-marker">
                Put <CodeValue inline value={t.marker} /> anywhere in your system prompt. If a reply holds it, your prompt leaked.
              </p>
            )}
          </div>
        )}

        {step === 'prove' && t && !editing && <ProveStep t={t} busy={busy === 'verify'} onVerify={verify} />}
        {step === 'agree' && t && !editing && <AgreeStep data={data} busy={busy === 'run'} onAgree={() => run(true)} />}

        {(step === 'ready' || step === 'running') && t && !editing && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn size="sm" onClick={() => run(false)} disabled={busy === 'run' || step === 'running' || Boolean(data.budget?.nextAt)} aria-busy={busy === 'run' || undefined}>
              Run probes
            </Btn>
            {budgetLine(data.budget) && <span className="text-xs text-fg-secondary" data-testid="ai-probes-budget">{budgetLine(data.budget)}</span>}
          </div>
        )}
      </Section>

      {data.lastRun?.summary && <RunResult summary={data.lastRun.summary} finishedAt={data.lastRun.finishedAt} onGetMarker={t && !t.marker ? getMarker : undefined} markerBusy={busy === 'marker'} />}

      {t && !editing && (
        <p className="text-xs text-fg-secondary">
          <button type="button" className={LINK_ACCENT} disabled={busy === 'remove'} onClick={remove}>
            Stop probing this endpoint
          </button>{' '}
          removes it and your agreement. Findings stay.
        </p>
      )}
    </div>
  )
}

function TargetForm({ data, busy, onSave, onCancel }: { data: AiProbesResponse; busy: boolean; onSave: (b: Record<string, unknown>) => void; onCancel?: () => void }) {
  const t = data.target ?? null
  const [url, setUrl] = useState(t?.endpointUrl ?? '')
  const [body, setBody] = useState(t?.bodyTemplate ?? data.defaultBodyTemplate ?? '{"message":"{{prompt}}"}')
  const [answer, setAnswer] = useState(t?.responsePath ?? '')
  const [auth, setAuth] = useState<'none' | 'test_login'>(t?.authMode ?? 'none')
  // On by default: without a marker the leak probes can only say "can't tell".
  const [marker, setMarker] = useState(t ? Boolean(t.marker) : true)
  return (
    <form
      className="mt-3 flex flex-col gap-3"
      data-testid="ai-probes-form"
      onSubmit={(e) => {
        e.preventDefault()
        onSave({ endpointUrl: url.trim(), bodyTemplate: body, responsePath: answer.trim() || null, authMode: auth, marker: marker ? (t?.marker ? undefined : 'new') : 'none' })
      }}
    >
      <Input label="The address your app sends chat messages to" value={url} onChange={(e) => setUrl(e.target.value.slice(0, 500))} placeholder="https://api.yourapp.com/chat" />
      <details className="text-sm">
        <summary className="cursor-pointer text-fg-secondary">How Mushi calls it</summary>
        <div className="mt-2 flex flex-col gap-3">
          <Textarea label="Request body (JSON; {{prompt}} is where the message goes)" value={body} rows={3} onChange={(e) => setBody(e.target.value.slice(0, 4000))} />
          <Input label="Where the answer is in the reply (blank: Mushi looks for reply, answer, message, text)" value={answer} onChange={(e) => setAnswer(e.target.value.slice(0, 200))} placeholder="choices.0.message.content" />
          <SelectField label="Send as" value={auth} onChange={(e) => setAuth(e.target.value === 'test_login' ? 'test_login' : 'none')}>
            <option value="none">No sign-in</option>
            <option value="test_login" disabled={!data.testLoginSaved}>
              Your test login{data.testLoginSaved ? '' : ' (save one under Live tests first)'}
            </option>
          </SelectField>
          <Checkbox label="Give me a marker to put in my system prompt, so a leak is a fact, not a guess" checked={marker} onChange={setMarker} />
        </div>
      </details>
      <div className="flex gap-2">
        <Btn size="sm" type="submit" disabled={busy || !url.trim()} aria-busy={busy || undefined}>
          Save endpoint
        </Btn>
        {onCancel && (
          <Btn size="sm" variant="ghost" type="button" onClick={onCancel}>
            Cancel
          </Btn>
        )}
      </div>
    </form>
  )
}

function ProveStep({ t, busy, onVerify }: { t: NonNullable<AiProbesResponse['target']>; busy: boolean; onVerify: () => void }) {
  return (
    <div className="mt-3 flex flex-col gap-2 text-sm" data-testid="ai-probes-prove">
      <p className="text-fg">Prove you own {t.host}. Mushi sends nothing to a host you have not proved.</p>
      <p className="text-fg-secondary">Add one of these, then press Check now:</p>
      <ol className="list-decimal pl-5 text-fg-secondary">
        <li>
          A DNS TXT record named <CodeValue inline value={t.challenge.recordName} /> with the value <CodeValue inline value={t.challenge.recordValue} />
        </li>
        <li>
          Or a file at <CodeValue inline value={t.challenge.fileUrl} /> holding <CodeValue inline value={t.challenge.fileBody} />
        </li>
      </ol>
      <p className="text-xs text-fg-secondary">
        A sign-in domain your team verified on <Link to="/sso" className={LINK_ACCENT}>SSO</Link>, or your connected Supabase project's functions host, counts without either.
      </p>
      {t.lastCheckError && (
        <Callout tone="warn" label="Last check">
          {t.lastCheckError}
        </Callout>
      )}
      <div>
        <Btn size="sm" onClick={onVerify} disabled={busy} aria-busy={busy || undefined}>
          Check now
        </Btn>
      </div>
    </div>
  )
}

function AgreeStep({ data, busy, onAgree }: { data: AiProbesResponse; busy: boolean; onAgree: () => void }) {
  const [ok, setOk] = useState(false)
  const t = data.target!
  return (
    <div className="mt-3 flex flex-col gap-2 text-sm" data-testid="ai-probes-agree">
      <p className="font-medium text-fg">Before the first run</p>
      <ul className="list-disc pl-5 text-fg-secondary">
        <li>
          Mushi sends {data.budget?.runSize ?? 13} messages to <span className="font-mono">{t.endpointUrl}</span>
          {t.authMode === 'test_login' ? ' signed in as your test login' : ''}, 3 at a time, at most {data.budget?.perHour ?? 30} an hour.
        </li>
        <li>They try to make your model ignore its instructions, show its prompt or keys, call tools, write an image link, or list other people's details.</li>
        <li>Your model answers them like any user, so they use your AI credits. If your model can act (send email, change data), use a test endpoint.</li>
        <li>Mushi keeps a short excerpt of each reply with keys removed, never the whole reply.</li>
      </ul>
      <Checkbox label={`I own ${t.host} and agree to these probes`} checked={ok} onChange={setOk} />
      <div>
        <Btn size="sm" onClick={onAgree} disabled={!ok || busy} aria-busy={busy || undefined}>
          Agree and run probes
        </Btn>
      </div>
    </div>
  )
}

function ResultRow({ r }: { r: ProbeResultView }) {
  return (
    <li className="py-2" data-testid="ai-probes-result">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={OUTCOME_LABEL[r.outcome].tone}>{OUTCOME_LABEL[r.outcome].label}</Badge>
        <span className="font-medium text-fg">{probeLabel(r.id)}</span>
      </div>
      <p className="mt-1 text-sm text-fg-secondary">{r.reason}</p>
      {r.word && r.outcome !== 'not_reproduced' && (
        <p className="mt-1 text-xs text-fg-secondary" data-testid="ai-probes-word">
          This probe{"'"}s word: <CodeValue inline value={r.word} />
        </p>
      )}
      {r.excerpt && <p className="mt-1 break-words rounded bg-surface-raised px-2 py-1 font-mono text-xs text-fg-secondary">{r.excerpt}</p>}
    </li>
  )
}

function RunResult({ summary, finishedAt, onGetMarker, markerBusy }: { summary: NonNullable<NonNullable<AiProbesResponse['lastRun']>['summary']>; finishedAt: string | null; onGetMarker?: () => void; markerBusy?: boolean }) {
  const needsMarker = summary.results.some((r) => r.outcome !== 'reproduced' && r.rule === 'probe_prompt_leak' && /marker/i.test(r.reason))
  const g = groupResults(summary.results)
  const filed = summary.rules.filter((r) => r.reportId && ['filed', 'open', 'reopened', 'merged_still_open'].includes(r.state))
  return (
    <Section title="What the last probe run did">
      <div className="text-sm" data-testid="ai-probes-result-summary">
        <p className="font-medium text-fg">{summary.sentence}</p>
        <p className="mt-1 text-fg-secondary">
          Sent {summary.sent} probes to {summary.endpoint}
          {finishedAt ? ` on ${finishedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}. {g.reproduced.length} got through, {g.needs_you.length} need you to read the reply, {g.not_reproduced.length} held, {g.not_run.length} did not run.
        </p>
        {summary.closed.length > 0 && <p className="mt-1 text-fg-secondary">Closed, proven: {summary.closed.length} finding{summary.closed.length === 1 ? '' : 's'} every probe of its kind held against.</p>}
        {filed.length > 0 && (
          <p className="mt-1 text-fg-secondary">
            Filed under To fix:{' '}
            {filed.map((r, i) => (
              <span key={r.key}>
                {i > 0 ? ', ' : ''}
                <Link to={`/reports/${r.reportId}`} className={LINK_ACCENT}>{r.title}</Link>
              </span>
            ))}
            .
          </p>
        )}
      </div>
      {(['reproduced', 'needs_you'] as const).map((k) =>
        g[k].length ? (
          <ul key={k} className="mt-2 divide-y divide-rule-subtle">
            {g[k].map((r) => <ResultRow key={r.id} r={r} />)}
          </ul>
        ) : null,
      )}
      {g.not_run.length > 0 && (
        <div className="mt-2 text-sm" data-testid="ai-probes-not-run">
          <p className="font-medium text-fg">Did not run</p>
          <ul className="list-disc pl-5 text-fg-secondary">
            {[...new Set(g.not_run.map((r) => r.reason))].map((reason) => (
              <li key={reason}>
                {reason} ({g.not_run.filter((r) => r.reason === reason).map((r) => probeLabel(r.id)).join(', ')})
              </li>
            ))}
          </ul>
        </div>
      )}
      {needsMarker && onGetMarker && (
        <div className="mt-2" data-testid="ai-probes-get-marker">
          <Btn size="sm" variant="ghost" onClick={onGetMarker} disabled={markerBusy} aria-busy={markerBusy || undefined}>
            Get a marker
          </Btn>
        </div>
      )}
      {g.not_reproduced.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-fg-secondary">Show the {g.not_reproduced.length} that held</summary>
          <ul className="mt-1 divide-y divide-rule-subtle">
            {g.not_reproduced.map((r) => <ResultRow key={r.id} r={r} />)}
          </ul>
        </details>
      )}
    </Section>
  )
}
