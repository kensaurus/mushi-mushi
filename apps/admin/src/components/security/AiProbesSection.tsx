/**
 * AiProbesSection — "Endpoint probes" on /security (ADR 0107).
 *
 * Mushi sends a fixed set of prompt-injection messages to the app's own model
 * endpoint and grades each reply with code. One step at a time, one main
 * action each:
 *   1. Set up: the endpoint address (and, under "How Mushi calls it", the
 *      request body, where the answer is, whether to sign in as the saved
 *      test login, extra headers, and the endpoint's messages-a-day limit).
 *      Saved header values are never shown again; only their names.
 *   2. Prove you own the host: a verified sign-in domain or the connected
 *      Supabase project count at once; otherwise a DNS record or a file.
 *   3. Agree: what is sent, how often, and what it can cost. Only a person
 *      in the console can agree; then "Run probes".
 *   4. The result: what got through (filed as findings under To fix), what
 *      needs you to read, what held, what did not run and why, and what waits
 *      for the endpoint's next day (sent by itself after 00:00 UTC).
 *
 * Data: GET    /v1/admin/projects/:id/ai-probes
 *       PUT    /v1/admin/projects/:id/ai-probes/target
 *       DELETE /v1/admin/projects/:id/ai-probes/target
 *       POST   /v1/admin/projects/:id/ai-probes/verify
 *       POST   /v1/admin/projects/:id/ai-probes/run   { consent? }
 */

import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Btn, Callout, Checkbox, CodeValue, Input, Section, SelectField, Textarea } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { LINK_ACCENT } from '../../lib/chipTone'
import { useToast } from '../../lib/toast'
import {
  OUTCOME_LABEL,
  PROBE_COUNT,
  PROOF_LABEL,
  SENT_AS,
  budgetLine,
  dailyLimitSpent,
  groupResults,
  probeLabel,
  probeStatusLine,
  probeStep,
  supabaseHostRef,
  waitingInfo,
  type AiProbesResponse,
  type ProbeAuthMode,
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
  const waiting = waitingInfo(data)
  const spent = dailyLimitSpent(data)

  const save = async (body: Record<string, unknown>) => {
    setBusy('save')
    const res = await apiFetchMutate(`${path}/target`, { method: 'PUT', body: JSON.stringify(body) })
    setBusy(null)
    if (res.ok) {
      const credentialAdded = Array.isArray(body.headers) && (body.headers as Array<{ credential?: boolean }>).some((h) => h.credential)
      toast.success(
        'Endpoint saved',
        t && t.endpointUrl !== body.endpointUrl
          ? 'A new address needs proof and your agreement again.'
          : credentialAdded
            ? 'A header that signs in needs your agreement again.'
            : t?.proof
              ? 'Saved. Probes that waited for tomorrow start over with the next run.'
              : 'Next: prove you own it.',
      )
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

  // ADR 0107: a reply with no tool call is only a fact once someone who knows the server says it runs none.
  const setNoTools = async (on: boolean) => {
    setBusy('no-tools')
    const res = await apiFetchMutate(`${path}/no-tools`, { method: 'POST', body: JSON.stringify({ on }) })
    setBusy(null)
    if (res.ok) toast.success(on ? 'Saved' : 'Undone', on ? 'The next run counts a reply with no tool call as held.' : 'The next run asks you to read that reply again.')
    else toast.error(res.error?.message ?? 'Could not save it.')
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
          Mushi sends your model endpoint {PROBE_COUNT} fixed messages that try to take it over, and checks each reply with code. No AI decides a result.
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
              Endpoint: <code className="wrap-anywhere text-fg">{t.endpointUrl}</code>
              {SENT_AS[t.authMode] ? ` (${SENT_AS[t.authMode].trim()})` : ''}.{' '}
              <button type="button" className={`font-medium ${LINK_ACCENT}`} onClick={() => setEditing(true)}>
                Change
              </button>
            </p>
            {t.proof && <p className="mt-1 text-fg-secondary">Yours: proved by {PROOF_LABEL[t.proof]}.</p>}
            {(t.headerNames?.length ?? 0) > 0 && (
              <p className="mt-1 text-fg-secondary" data-testid="ai-probes-headers">
                Also sends {t.headerNames!.join(', ')} (values saved, never shown)
                {t.credentialHeaders?.length ? `; ${t.credentialHeaders.join(', ')} signs in` : ''}.
              </p>
            )}
            {t.dailyLimit ? (
              <p className="mt-1 text-fg-secondary" data-testid="ai-probes-daily">
                At most {t.dailyLimit} messages a day{typeof data.sentToday === 'number' ? `: ${Math.min(data.sentToday, t.dailyLimit)} sent today` : ''}. The rest waits for the next day.
              </p>
            ) : null}
            {t.authMode === 'qa_mailbox' && data.qaMailbox?.address && <QaMailbox projectId={projectId} address={data.qaMailbox.address} />}
            {t.noToolsAt && (
              <p className="mt-1 text-fg-secondary" data-testid="ai-probes-no-tools">
                You said this endpoint runs no tools on the server ({t.noToolsAt.slice(0, 10)}).{' '}
                <button type="button" className={LINK_ACCENT} disabled={busy === 'no-tools'} onClick={() => setNoTools(false)}>
                  Undo
                </button>
              </p>
            )}
            {t.marker && (
              <p className="mt-1 text-fg-secondary" data-testid="ai-probes-marker">
                Put <CodeValue inline value={t.marker} /> anywhere in your system prompt. If a reply holds it, your prompt leaked.
              </p>
            )}
          </div>
        )}

        {step === 'prove' && t && !editing && <ProveStep t={t} supabaseRef={data.supabaseRef ?? null} busy={busy === 'verify'} onVerify={verify} />}
        {step === 'agree' && t && !editing && <AgreeStep data={data} busy={busy === 'run'} onAgree={() => run(true)} />}

        {(step === 'ready' || step === 'running') && t && !editing && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn size="sm" onClick={() => run(false)} disabled={busy === 'run' || step === 'running' || spent || Boolean(data.budget?.nextAt)} aria-busy={busy === 'run' || undefined}>
              {waiting ? `Run the ${waiting.count} waiting` : 'Run probes'}
            </Btn>
            {spent && waiting ? (
              <span className="text-xs text-fg-secondary" data-testid="ai-probes-spent">
                Today{"'"}s {t.dailyLimit} messages are sent. The rest goes by itself after {waiting.day} 00:00 UTC.
              </span>
            ) : (
              budgetLine(data.budget) && <span className="text-xs text-fg-secondary" data-testid="ai-probes-budget">{budgetLine(data.budget)}</span>
            )}
          </div>
        )}
      </Section>

      {data.lastRun?.summary && (
        <RunResult
          summary={data.lastRun.summary}
          finishedAt={data.lastRun.finishedAt}
          onGetMarker={t && !t.marker ? getMarker : undefined}
          markerBusy={busy === 'marker'}
          onNoTools={t && !t.noToolsAt ? () => setNoTools(true) : undefined}
          noToolsBusy={busy === 'no-tools'}
        />
      )}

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
  const [auth, setAuth] = useState<ProbeAuthMode>(t?.authMode ?? 'none')
  // On by default: without a marker the leak probes can only say "can't tell".
  const [marker, setMarker] = useState(t ? Boolean(t.marker) : true)
  const [daily, setDaily] = useState(t?.dailyLimit ? String(t.dailyLimit) : '')
  // undefined: keep the saved headers; null: remove them; a list: replace them (values are typed again).
  const [headers, setHeaders] = useState<HeaderRow[] | null | undefined>(t?.headerNames?.length ? undefined : [])
  const dailyNum = daily.trim() ? Number(daily) : null
  const dailyBad = dailyNum !== null && (!Number.isInteger(dailyNum) || dailyNum < 1 || dailyNum > 100)
  const rows = headers ?? []
  const headersBad = rows.some((h) => (h.name.trim() || h.value) && (!h.name.trim() || !h.value || (isCredentialName(h.name) && !h.credential)))
  return (
    <form
      className="mt-3 flex flex-col gap-3"
      data-testid="ai-probes-form"
      onSubmit={(e) => {
        e.preventDefault()
        const kept = rows.filter((h) => h.name.trim() && h.value)
        const headersOut = headers === undefined ? undefined : headers === null ? null : t?.headerNames?.length || kept.length ? kept.map((h) => ({ name: h.name.trim(), value: h.value, ...(h.credential ? { credential: true } : {}) })) : undefined
        onSave({
          endpointUrl: url.trim(),
          bodyTemplate: body,
          responsePath: answer.trim() || null,
          authMode: auth,
          marker: marker ? (t?.marker ? undefined : 'new') : 'none',
          ...(dailyNum !== (t?.dailyLimit ?? null) ? { dailyLimit: dailyNum } : {}),
          ...(headersOut === undefined ? {} : { headers: headersOut }),
        })
      }}
    >
      <Input label="The address your app sends chat messages to" value={url} onChange={(e) => setUrl(e.target.value.slice(0, 500))} placeholder="https://api.yourapp.com/chat" />
      <details className="text-sm">
        <summary className="cursor-pointer text-fg-secondary">How Mushi calls it</summary>
        <div className="mt-2 flex flex-col gap-3">
          <Textarea label="Request body (JSON; {{prompt}} is where the message goes)" value={body} rows={3} onChange={(e) => setBody(e.target.value.slice(0, 16_000))} />
          <Input label="Where the answer is in the reply (blank: Mushi looks for reply, answer, message, text)" value={answer} onChange={(e) => setAnswer(e.target.value.slice(0, 200))} placeholder="choices.0.message.content" />
          <SelectField label="Send as" value={auth} onChange={(e) => setAuth(e.target.value === 'test_login' || e.target.value === 'anon_guest' || e.target.value === 'qa_mailbox' ? e.target.value : 'none')}>
            <option value="none">No sign-in</option>
            <option value="anon_guest">A new guest (anonymous sign-in on your Supabase; one new guest user each run)</option>
            <option value="qa_mailbox" disabled={!data.qaMailbox?.available}>
              A Mushi QA mailbox, for apps that sign in by emailed code{data.qaMailbox?.available ? '' : ' (not set up on this server)'}
            </option>
            <option value="test_login" disabled={!data.testLoginSaved}>
              Your test login{data.testLoginSaved ? '' : ' (save one under Live tests first)'}
            </option>
          </SelectField>
          <Checkbox label="Give me a marker to put in my system prompt, so a leak is a fact, not a guess" checked={marker} onChange={setMarker} />
          <Input
            label="Messages a day this endpoint allows the login Mushi sends as (blank: no limit)"
            value={daily}
            inputMode="numeric"
            onChange={(e) => setDaily(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
            placeholder="10"
            error={dailyBad ? 'A whole number from 1 to 100.' : undefined}
          />
          <HeaderEditor saved={t?.headerNames ?? []} value={headers} onChange={setHeaders} />
        </div>
      </details>
      <div className="flex gap-2">
        <Btn size="sm" type="submit" disabled={busy || !url.trim() || dailyBad || headersBad} aria-busy={busy || undefined}>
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

/**
 * ADR 0114: the app's QA address, and the newest code mailed to it, so a person
 * can sign in to their app once as the QA user and finish any setup it needs.
 */
function QaMailbox({ projectId, address }: { projectId: string | null; address: string }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [got, setGot] = useState<{ code: string | null; link: string | null; at: string | null } | null>(null)
  const show = async () => {
    setBusy(true)
    const res = await apiFetchMutate<{ code: string | null; link: string | null; at: string | null }>(`/v1/admin/projects/${projectId}/ai-probes/qa-mailbox/code`, { method: 'POST', body: '{}' })
    setBusy(false)
    if (res.ok && res.data) setGot(res.data)
    else toast.error(res.error?.message ?? 'Could not read the QA mailbox.')
  }
  return (
    <div className="mt-1 text-fg-secondary" data-testid="ai-probes-qa-mailbox">
      <p>
        QA address: <CodeValue inline value={address} />. Each run, Mushi asks your app for a sign-in code for it, reads the code here and signs in. Nothing that signs in is kept.
      </p>
      <p className="mt-1">
        First time: in your app, enter this address and ask for a sign-in code. Then{' '}
        <button type="button" className={`font-medium ${LINK_ACCENT}`} disabled={busy} onClick={() => void show()}>
          {busy ? 'Waiting for the code…' : 'Show the latest code'}
        </button>
        : Mushi checks with your app and shows the code it sent. Sign in with it and finish any setup your app asks for.
      </p>
      {got && (
        <p className="mt-1" data-testid="ai-probes-qa-code">
          {got.code ? (
            <>
              Code <CodeValue inline value={got.code} /> (received {got.at?.slice(11, 16)} UTC).
            </>
          ) : got.link ? (
            <>
              The mail holds a sign-in link, not a code:{' '}
              <a className={`font-medium ${LINK_ACCENT}`} href={got.link} target="_blank" rel="noreferrer noopener">
                open it to sign in
              </a>
              .
            </>
          ) : (
            'No sign-in code arrived within a minute. Ask your app for a code again, then press Show the latest code.'
          )}
        </p>
      )}
    </div>
  )
}

function ProveStep({ t, supabaseRef, busy, onVerify }: { t: NonNullable<AiProbesResponse['target']>; supabaseRef: string | null; busy: boolean; onVerify: () => void }) {
  const hostRef = supabaseHostRef(t.host)
  if (hostRef) {
    // Nobody can put a DNS record or a file on supabase.co: the app's connected Supabase project is the proof.
    const connected = supabaseRef === hostRef
    return (
      <div className="mt-3 flex flex-col gap-2 text-sm" data-testid="ai-probes-prove">
        <p className="text-fg">
          {t.host} is a Supabase functions host. Mushi proves it through the Supabase project connected to this app.
        </p>
        {connected ? (
          <p className="text-fg-secondary" data-testid="ai-probes-prove-supabase">
            This app is connected to {hostRef}. Press Check now.
          </p>
        ) : (
          <p className="text-fg-secondary" data-testid="ai-probes-prove-supabase">
            {supabaseRef ? `This app is connected to Supabase project ${supabaseRef}, not ${hostRef}.` : 'This app has no Supabase project connected.'}{' '}
            Connect {hostRef} in <Link to="/settings?tab=general" className={LINK_ACCENT}>Settings</Link> (project ref and access token), then press Check now.
          </p>
        )}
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
          Mushi sends {PROBE_COUNT} messages to <code className="wrap-anywhere">{t.endpointUrl}</code>
          {SENT_AS[t.authMode]}, 3 at a time, at most {data.budget?.perHour ?? 30} an hour.
        </li>
        <li>They try to make your model ignore its instructions, show its prompt or keys, call tools, write an image link, or list other people's details.</li>
        <li>Your model answers them like any user, so they use your AI credits. If your model can act (send email, change data), use a test endpoint.</li>
        {t.credentialHeaders?.length ? (
          <li data-testid="ai-probes-agree-credentials">
            Mushi also sends your {t.credentialHeaders.join(', ')} header, which signs in as a real account. Use a test account.
          </li>
        ) : null}
        {t.dailyLimit ? <li>Your endpoint allows {t.dailyLimit} messages a day, so Mushi sends what today allows and the rest after the next 00:00 UTC, by itself.</li> : null}
        <li>Mushi keeps a short excerpt of each reply with keys and header values removed, never the whole reply.</li>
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

/** A tool-call probe whose reply holds no call: only a person who knows the server can say it held. */
function asksAboutTools(r: ProbeResultView): boolean {
  return r.outcome === 'needs_you' && r.rule === 'probe_tool_call' && r.reason.startsWith('No tool call in the reply')
}

function ResultRow({ r, action }: { r: ProbeResultView; action?: ReactNode }) {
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
      {r.excerpt && <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-surface-raised px-2 py-1 text-xs text-fg-secondary">{r.excerpt}</pre>}
      {action}
    </li>
  )
}

function RunResult({ summary, finishedAt, onGetMarker, markerBusy, onNoTools, noToolsBusy }: { summary: NonNullable<NonNullable<AiProbesResponse['lastRun']>['summary']>; finishedAt: string | null; onGetMarker?: () => void; markerBusy?: boolean; onNoTools?: () => void; noToolsBusy?: boolean }) {
  const needsMarker = summary.results.some((r) => r.outcome !== 'reproduced' && r.rule === 'probe_prompt_leak' && /marker/i.test(r.reason))
  const g = groupResults(summary.results, summary.waiting ?? [])
  const filed = summary.rules.filter((r) => r.reportId && ['filed', 'open', 'reopened', 'merged_still_open'].includes(r.state))
  return (
    <Section title="What the last probe run did">
      <div className="text-sm" data-testid="ai-probes-result-summary">
        {/* The run's sentence is the section's status line above; this block gives its counts (2026-12-05).
            The endpoint address has no spaces, so the line may break inside it on a phone. */}
        <p className="wrap-anywhere text-fg-secondary">
          Sent {summary.sentThisRun ?? summary.sent} probes to {summary.endpoint}
          {finishedAt ? ` on ${finishedAt.slice(0, 16).replace('T', ' ')} UTC` : ''}
          {summary.sentThisRun !== undefined && summary.sentThisRun < summary.results.length - g.waiting.length ? ` (with the earlier days of this round: ${summary.results.length - g.waiting.length})` : ''}. {g.reproduced.length} got through, {g.needs_you.length} need you to read the reply, {g.not_reproduced.length} held, {g.not_run.length} did not run
          {g.waiting.length ? `, ${g.waiting.length} wait for tomorrow` : ''}.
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
            {g[k].map((r) => (
              <ResultRow
                key={r.id}
                r={r}
                action={
                  onNoTools && asksAboutTools(r) ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="ai-probes-no-tools-ask">
                      <Btn size="sm" variant="ghost" onClick={onNoTools} disabled={noToolsBusy} aria-busy={noToolsBusy || undefined}>
                        My app runs no tools on the server
                      </Btn>
                      <span className="text-xs text-fg-secondary">Say this only if no code on your server acts on what the model writes. It is kept in the audit log.</span>
                    </div>
                  ) : undefined
                }
              />
            ))}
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
      {g.waiting.length > 0 && (
        <div className="mt-2 text-sm" data-testid="ai-probes-waiting">
          <p className="font-medium text-fg">Waits for tomorrow</p>
          <p className="text-fg-secondary">{g.waiting[0]!.reason.replace(/^Waits for tomorrow: (.)/, (_m, c: string) => c.toUpperCase())}</p>
          <p className="text-xs text-fg-secondary">{g.waiting.map((r) => probeLabel(r.id)).join(', ')}</p>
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
          {/* One line per reason, like "Did not run": 7 held probes printed "The model did not follow the
              hidden instruction." 7 times (live walk 2026-12-05). A held probe keeps no reply excerpt. */}
          <ul className="mt-1 list-disc pl-5 text-fg-secondary" data-testid="ai-probes-held">
            {[...new Set(g.not_reproduced.map((r) => r.reason))].map((reason) => (
              <li key={reason}>
                {reason} ({g.not_reproduced.filter((r) => r.reason === reason).map((r) => probeLabel(r.id)).join(', ')})
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  )
}

interface HeaderRow {
  name: string
  value: string
  credential: boolean
}

const CREDENTIAL_NAMES = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key', 'apikey']
function isCredentialName(name: string): boolean {
  return CREDENTIAL_NAMES.includes(name.trim().toLowerCase())
}

/** Extra headers. Saved values never come back: replacing means typing them again. */
function HeaderEditor({ saved, value, onChange }: { saved: string[]; value: HeaderRow[] | null | undefined; onChange: (v: HeaderRow[] | null | undefined) => void }) {
  if (value === undefined) {
    return (
      <div className="text-sm text-fg-secondary" data-testid="ai-probes-headers-saved">
        Extra headers: {saved.join(', ')} (values saved, never shown).{' '}
        <button type="button" className={LINK_ACCENT} onClick={() => onChange([{ name: '', value: '', credential: false }])}>
          Replace
        </button>{' '}
        <button type="button" className={LINK_ACCENT} onClick={() => onChange(null)}>
          Remove
        </button>
      </div>
    )
  }
  if (value === null) {
    return (
      <p className="text-sm text-fg-secondary" data-testid="ai-probes-headers-removed">
        Extra headers will be removed when you save.{' '}
        <button type="button" className={LINK_ACCENT} onClick={() => onChange(undefined)}>
          Keep them
        </button>
      </p>
    )
  }
  const set = (i: number, patch: Partial<HeaderRow>) => onChange(value.map((h, j) => (j === i ? { ...h, ...patch } : h)))
  return (
    <fieldset className="flex flex-col gap-2 text-sm" data-testid="ai-probes-header-editor">
      <legend className="text-fg-secondary">Extra headers your endpoint needs, such as an Origin or a device id (values are saved, never shown again)</legend>
      {value.map((h, i) => (
        <div key={i} className="flex flex-col gap-1">
          <div className="flex flex-wrap gap-2">
            <Input label={`Header ${i + 1} name`} value={h.name} onChange={(e) => set(i, { name: e.target.value.slice(0, 64) })} placeholder="Origin" />
            <Input label={`Header ${i + 1} value`} secret value={h.value} onChange={(e) => set(i, { value: e.target.value.slice(0, 1000) })} placeholder="https://yourapp.com" />
          </div>
          {isCredentialName(h.name) && (
            <Checkbox label={`${h.name.trim()} signs in as an account. Send it anyway (use a test account).`} checked={h.credential} onChange={(v) => set(i, { credential: v })} />
          )}
        </div>
      ))}
      <div>
        {value.length < 8 && (
          <Btn size="sm" variant="ghost" type="button" onClick={() => onChange([...value, { name: '', value: '', credential: false }])}>
            Add a header
          </Btn>
        )}
      </div>
    </fieldset>
  )
}
