// mushi-mushi-allowlist: a page of panes (pageFrameForPath): Layout adds no padding here, so there is no stack root; each pane pads itself with PANE_PAD
/**
 * FILE: apps/admin/src/pages/PersonasPage.tsx
 * PURPOSE: /personas — the persona studio (ADR 0073, Plan 025 P3). Who a
 *          first-time user test plays: a name, what they came to do, the
 *          language they read, the device they hold, how much they know, what
 *          they need to use an app, how patient they are and what one test may
 *          spend. Start from a preset, change it with a live preview of what the
 *          visitor model will read, and see each persona's tests as a sparkline.
 *          The app's test-account setting (may a test sign up?) lives here too,
 *          behind the line at the foot of the list. The list stays beside the
 *          persona being read (ADR 0153); on a phone one of the two has the page.
 *
 * Data: GET /v1/admin/projects/:pid/personas
 * Writes: POST/PATCH/DELETE …/personas[/:id], PUT …/test-accounts
 * Live: Realtime on ux_runs, so a test that ends updates its persona's history.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PageLoadError } from '../components/PageLoadError'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { StatusMark } from '../components/signal/StatusMark'
import { PaneBody, PaneFoot } from '../components/split/PaneBody'
import { PaneRow } from '../components/split/PaneList'
import { Btn, Loading } from '../components/ui'
import { formatRelative } from '../components/ui/metrics'
import { StatLine } from '../components/ui/stat-line'
import { PersonaAvatar } from '../components/personas/PersonaAvatar'
import { PersonaDetail, personaHolds, PersonaResult, PersonaRow } from '../components/personas/PersonaDetail'
import { PersonaEditor, type TypedPersona } from '../components/personas/PersonaEditor'
import { PresetGallery } from '../components/personas/PresetGallery'
import { TestAccountsCard, testAccountsNow } from '../components/personas/TestAccountsCard'
import { usePageData } from '../lib/usePageData'
import { usePaneList, withParam } from '../lib/usePaneList'
import { useWideBody } from '../lib/useWideBody'
import { useRealtimeReload } from '../lib/realtime'
import { apiFetchMutate } from '../lib/supabase'
import { PANE_FROM_REM, PANE_PAD, TOP_LINE_CLASS } from '../lib/pageLayout'
import { budgetLine, formatUsd, type Persona, type PersonaFields, type PersonaPresetId, type PersonasData } from '../lib/personas'

export function PersonasPage() {
  const projectId = useActiveProjectId()
  if (projectId) return <PersonaStudio key={projectId} projectId={projectId} />
  return (
    <Frame numbers={null}>
      <div className={PANE_PAD}>
        <NoAppState purpose="see its personas" />
      </div>
    </Frame>
  )
}

/** The page's top line, and what fills the window under it. */
function Frame({ numbers, action, dialogs, children }: { numbers: ReactNode; action?: ReactNode; /** Beside the body, never in it: the body is measured, so it must stay the same element while the page loads. */ dialogs?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col" data-testid="mushi-page-personas">
      <div className={TOP_LINE_CLASS.panes}>
        <PageHeaderBar
          title="Personas"
          strip={numbers}
          keepTitle
          helpTitle="What is a persona?"
          helpWhatIsIt="A persona is a kind of person your first-time user test plays: someone on a phone who reads Japanese, a screen-reader user, someone who leaves after a few taps. Each one sets the browser the visitor gets (screen size, zoom, language), how it moves (mouse, touch, keyboard only), how patient it is and the most one test may spend on AI. The short text the visitor model reads is shown as you edit."
          helpHowToUse="Press New persona to add a preset or make your own. Pick a persona in the list to see it: the window its visitor gets, how its tests went and the words the visitor model reads. Press Test with this persona to open the first-time user test with it picked. Test accounts, at the foot of the list, let a test get past your sign-up page."
          helpFlowPath="/personas"
        >
          {action ? <PhoneLead>{action}</PhoneLead> : null}
        </PageHeaderBar>
      </div>
      {children}
      {dialogs}
    </div>
  )
}

/** What the pane shows instead of the chosen persona: the presets, an empty form, one to change, or the test accounts. */
type Panel = { kind: 'choose' } | { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'accounts' } | null

/** A blank persona to start from: the first-time visitor preset's settings, without its name. */
function blankStart(data: PersonasData): PersonaFields {
  const base = data.presets.find((p) => p.id === 'first_time')
  return {
    name: '',
    preset: null,
    goal: null,
    locale: base?.locale ?? 'en-US',
    device: base?.device ?? 'desktop',
    expertise: base?.expertise ?? 'new',
    accessibility: [],
    patienceSteps: base?.patienceSteps ?? 30,
    costCapUsd: base?.costCapUsd ?? 1,
    notes: null,
  }
}

/** What New persona opens: the presets not in use yet, one line each, and an empty form. */
function NewPersona({ first, presets, canEdit, canAdd, adding, onAdd, onOwn, onCancel }: { /** The app has none yet. */ first: boolean; presets: PersonasData['presets']; canEdit: boolean; canAdd: boolean; adding: PersonaPresetId | null; onAdd: (id: PersonaPresetId) => void; onOwn: () => void; onCancel?: () => void }) {
  return (
    <section aria-labelledby="persona-presets" className="flex flex-col gap-2" data-testid="persona-new">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="persona-presets" className="text-xl leading-7 font-semibold tracking-tight text-fg">
          {first ? 'Start from a preset' : 'New persona'}
        </h3>
        <div className="flex items-center gap-2">
          {canEdit && (
            <Btn kind="save" glyph="edit" size="sm" variant="ghost" onClick={onOwn}>
              Make your own
            </Btn>
          )}
          {onCancel && (
            <Btn kind="quiet" size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Btn>
          )}
        </div>
      </div>
      {first && <p className="max-w-prose text-sm text-fg-secondary" data-testid="personas-none">No personas yet. Every test plays a plain first-time visitor until you add one.</p>}
      <p className="max-w-prose text-sm text-fg-secondary">
        {!canEdit
          ? 'Each is a person your app should work for. Anyone on the team who is not a viewer can add them.'
          : presets.length === 0
            ? 'Every preset is in your list already.'
            : first
              ? 'Each is a person your app should work for. Add one, then change anything about it.'
              : 'Add one of these, then change anything about it.'}
      </p>
      <PresetGallery presets={presets} canAdd={canAdd} adding={adding} onAdd={onAdd} />
    </section>
  )
}

const NO_PERSONAS: readonly Persona[] = []

function PersonaStudio({ projectId }: { projectId: string }) {
  const path = `/v1/admin/projects/${projectId}/personas`
  const q = usePageData<PersonasData>(path)
  useRealtimeReload([{ table: 'ux_runs', filter: `project_id=eq.${projectId}` }], () => q.reload())

  const [params, setParams] = useSearchParams()
  const { hash } = useLocation()
  const [bodyRef, wide] = useWideBody<HTMLDivElement>(PANE_FROM_REM)
  const [panel, setPanel] = useState<Panel>(hash === '#test-accounts' ? { kind: 'accounts' } : null)
  const [adding, setAdding] = useState<PersonaPresetId | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Persona | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  // Held here, not in the pane: a signing secret is shown once, and a form moves when the window gets narrow.
  const [secret, setSecret] = useState<string | null>(null)
  const typed = useRef<TypedPersona | null>(null)
  const [dirty, setDirty] = useState(false)
  /** Where to go once the person agrees to lose what they typed. */
  const [leave, setLeave] = useState<(() => void) | null>(null)
  const leaving = useCallback((go: () => void) => (dirty ? setLeave(() => go) : go()), [dirty])

  const data = q.data
  const personas = data?.personas ?? NO_PERSONAS
  const asked = params.get('persona')
  const show = useCallback(
    (id: string | null) => {
      // On a phone the persona has the page, so the browser's Back returns to the list, also after a step to the next one.
      setParams((now) => withParam(now, 'persona', id), { replace: wide !== false || id === null || asked !== null, preventScrollReset: true })
    },
    [setParams, wide, asked],
  )
  const openPanel = (next: Panel) => {
    typed.current = null
    setNotice(null)
    setActionError(null)
    setPanel(next)
  }
  const inHand = usePaneList<Persona>({
    rows: personas,
    idOf: (p) => p.id,
    picked: asked,
    scopeKey: projectId,
    onPick: (id) => {
      openPanel(null)
      show(id)
    },
    // The keys never throw away what is being typed.
    wide: wide && !dirty,
    noun: 'persona',
  })
  const pick = (id: string) => leaving(() => inHand.pick(id))

  // A persona deleted elsewhere while its form is open closes the form instead of turning it into a new one.
  const editing = panel?.kind === 'edit' ? personas.find((p) => p.id === panel.id) : undefined
  const at: Panel = panel?.kind === 'edit' && !editing ? null : panel
  const alone = wide === false && (at !== null || personas.some((p) => p.id === asked))

  // Only without data: a failed refresh keeps what is on screen (a signing secret shown once must not vanish with it).
  if (!data) {
    const waiting = q.error ? <PageLoadError error={q.error} code={q.errorCode} resource="personas" endpoint={path} requestId={q.requestId} onRetry={q.reload} /> : <Loading text="Loading personas…" />
    return (
      <Frame numbers={null}>
        <PaneBody bodyRef={bodyRef} wide={wide} instead={waiting} id="personas" listName="persona list" listRef={inHand.listRef} list={null} label="The selected persona" itemId={null} pane={null} />
      </Frame>
    )
  }

  const n = personas.length
  const atLimit = n >= data.limit
  const canAdd = data.canEdit && !atLimit
  const usedPresets = new Set(personas.map((p) => p.preset).filter(Boolean))
  const lastRunAt = personas
    .flatMap((p) => (p.runs ?? []).map((r) => r.started_at))
    .sort()
    .at(-1)

  async function addPreset(id: PersonaPresetId) {
    setAdding(id)
    setActionError(null)
    setNotice(null)
    const res = await apiFetchMutate<{ persona: Persona }>(path, { method: 'POST', body: JSON.stringify({ preset: id }) })
    setAdding(null)
    if (!res.ok) {
      setActionError(res.error?.message ?? 'The persona was not added. Try again in a minute.')
      return
    }
    setPanel(null)
    setNotice(`Added ${res.data?.persona.name ?? 'the persona'}. Change it with Edit, or test with it now.`)
    if (res.data) show(res.data.persona.id)
    q.reload()
  }

  async function confirmDelete() {
    if (!deleting) return
    setDeleteBusy(true)
    setActionError(null)
    const res = await apiFetchMutate<{ id: string; archived: boolean }>(`${path}/${deleting.id}`, { method: 'DELETE' })
    setDeleteBusy(false)
    if (!res.ok) {
      setActionError(res.error?.message ?? 'It was not deleted. Try again in a minute.')
      setDeleting(null)
      return
    }
    setNotice(`Deleted ${deleting.name}. Its past tests keep it.`)
    inHand.settled(deleting.id)
    if (asked === deleting.id) show(null)
    setDeleting(null)
    q.reload()
  }

  const budget = data.budget
  const numbers =
    // On a phone the open persona needs the room, and the month's budget stands under the list.
    n === 0 || alone ? null : (
      <StatLine
        className="-mx-1.5"
        label="Personas"
        data-testid="personas-status"
        items={[
          { key: 'count', label: 'In use', value: `${n} of ${data.limit}` },
          { key: 'last', label: 'Last test', value: lastRunAt ? formatRelative(lastRunAt) : 'None yet' },
          ...(wide ? [{ key: 'budget', label: 'This month', value: !budget ? 'unknown' : budget.monthlyUsd == null ? 'no limit' : `${formatUsd(budget.spentUsd)} of ${formatUsd(budget.monthlyUsd)}`, detail: budgetLine(budget) }] : []),
        ]}
      />
    )
  // The line above has room for the sum only: what it holds or estimates is said here.
  const budgetSays = wide === true && (!budget || budget.monthlyUsd == null || (budget.heldUsd ?? 0) > 0 || (budget.estimatedUsd ?? 0) > 0)
  const budgetText = (
    <p className="text-sm text-fg-secondary" data-testid="personas-budget">
      {budgetLine(budget)}
    </p>
  )
  const says = (
    <>
      {q.error && <PageLoadError error={q.error} code={q.errorCode} resource="personas" endpoint={path} requestId={q.requestId} onRetry={q.reload} />}
      {notice && !actionError && (
        <p role="status" className="text-sm text-fg">
          {notice}
        </p>
      )}
      {actionError && (
        <p role="alert" className="text-sm text-danger">
          {actionError}
        </p>
      )}
    </>
  )
  const saysNow = Boolean(q.error || notice || actionError)
  const listSays = !data.canEdit || atLimit || budgetSays
  const headed = saysNow || listSays

  const editor = at?.kind === 'new' || at?.kind === 'edit' ? (
    <PersonaEditor
      key={at.kind === 'edit' ? at.id : 'new'}
      projectId={projectId}
      start={editing ?? blankStart(data)}
      persona={editing}
      kept={typed}
      onDirty={setDirty}
      onCancel={() => openPanel(null)}
      onSaved={(name) => {
        openPanel(null)
        setNotice(`Saved ${name}.`)
        q.reload()
      }}
    />
  ) : null

  const persona = inHand.row
  const choose = (first: boolean) => (
    <NewPersona
      first={first}
      presets={data.presets.filter((p) => !usedPresets.has(p.id))}
      canEdit={data.canEdit}
      canAdd={canAdd}
      adding={adding}
      onAdd={(id) => void addPreset(id)}
      onOwn={() => openPanel({ kind: 'new' })}
      onCancel={first ? undefined : () => openPanel(null)}
    />
  )
  const accounts = <TestAccountsCard projectId={projectId} setting={data.testAccounts} secret={secret} onSecret={setSecret} onSaved={q.reload} />
  const pane =
    editor ??
    (at?.kind === 'choose' ? (
      choose(false)
    ) : at?.kind === 'accounts' ? (
      accounts
    ) : persona ? (
      <PersonaDetail persona={persona} gone={inHand.gone} canEdit={data.canEdit} onEdit={() => openPanel({ kind: 'edit', id: persona.id })} onDelete={() => setDeleting(persona)} />
    ) : null)

  const accountsWords = secret ? 'Copy the new signing secret' : testAccountsNow(data.testAccounts)
  const accountsLine = (
    <PaneFoot
      title="Test accounts"
      words={
        <span className="inline-flex max-w-full items-center gap-1.5">
          <StatusMark status={secret ? 'waiting' : data.testAccounts.mode === 'off' ? 'idle' : 'passed'} className="shrink-0" />
          <span className="truncate">{accountsWords}</span>
        </span>
      }
      shown={at?.kind === 'accounts'}
      onShow={() => leaving(() => openPanel({ kind: 'accounts' }))}
      data-testid="personas-accounts-line"
    />
  )

  const back = () =>
    leaving(() => {
      openPanel(null)
      if (at === null) show(null)
    })
  const instead =
    n === 0 && at === null ? (
      <div className="@container flex flex-col gap-4">
        {says}
        {choose(true)}
        <div className="border-t border-rule-subtle pt-4">{accounts}</div>
        {budgetText}
      </div>
    ) : n === 0 ? (
      // The first persona's form: its Cancel is the way back.
      <div className="@container flex flex-col gap-3">
        {says}
        {pane}
      </div>
    ) : null

  const dialogs = (
    <>
      {leave && (
        <ConfirmDialog
          title="Leave without saving?"
          body="What you typed here is lost."
          confirmLabel="Leave"
          onConfirm={() => {
            leave()
            setLeave(null)
          }}
          onCancel={() => setLeave(null)}
        />
      )}

      {deleting && (
        <ConfirmDialog confirmKind="destructive"
          title={`Delete ${deleting.name}?`}
          body="Past tests keep it and still show who they played. It leaves this page and the persona picker of the first-time user test."
          confirmLabel="Delete"
          tone="danger"
          loading={deleteBusy}
          onConfirm={confirmDelete}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  )

  return (
    <Frame
      numbers={numbers}
      dialogs={dialogs}
      action={
        data.canEdit && n > 0 ? (
          <Btn kind="save" glyph="plus" size="sm" onClick={() => leaving(() => openPanel({ kind: 'choose' }))} disabled={atLimit || at?.kind === 'choose'}>
            New persona
          </Btn>
        ) : undefined
      }
    >
      <PaneBody
        bodyRef={bodyRef}
        wide={wide}
        instead={instead}
        id="personas"
        listName="persona list"
        listRef={inHand.listRef}
        listTestId="persona-list"
        head={
          headed ? (
            <div className="layout-nested flex shrink-0 flex-col gap-1 border-b border-rule-subtle bg-surface-raised px-4 py-3">
              {says}
              {!data.canEdit && <p className="text-sm text-fg-secondary">You can see this app’s personas. Viewers cannot add, change or delete them.</p>}
              {atLimit && data.canEdit && <p className="text-sm text-fg-secondary">This app keeps at most {data.limit} personas. Delete one to add another.</p>}
              {budgetSays && budgetText}
            </div>
          ) : null
        }
        list={
          <>
            <ul aria-label="Your personas">
              {personas.map((p) =>
                wide ? (
                  <PaneRow
                    key={p.id}
                    id={p.id}
                    data-testid="persona-row"
                    current={(at === null ? inHand.rowId : at.kind === 'edit' ? at.id : null) === p.id}
                    mark={<PersonaResult persona={p} />}
                    title={
                      <span className="group inline-flex min-w-0 max-w-full items-center gap-2 align-middle">
                        <PersonaAvatar persona={p} size="sm" decorative />
                        <span className="truncate">{p.name}</span>
                      </span>
                    }
                    fullTitle={p.name}
                    note={personaHolds(p)}
                    to={{ search: withParam(params, 'persona', p.id).toString() }}
                    at={p.runs?.[0]?.started_at}
                    onPick={() => pick(p.id)}
                  />
                ) : (
                  <PersonaRow key={p.id} persona={p} onPick={() => pick(p.id)} />
                ),
              )}
            </ul>
            {wide ? null : (
              <>
                {accountsLine}
                <div className="px-4 py-3">{budgetText}</div>
              </>
            )}
          </>
        }
        foot={accountsLine}
        label={at?.kind === 'accounts' ? 'Test accounts' : at ? 'New or changed persona' : 'The selected persona'}
        itemId={at ? `${at.kind}${at.kind === 'edit' ? `:${at.id}` : ''}` : inHand.rowId}
        paneTestId="persona-pane"
        pane={
          alone && saysNow ? (
            <>
              <div className="mb-3 flex flex-col gap-1">{says}</div>
              {pane}
            </>
          ) : (
            pane
          )
        }
        back={
          alone
            ? { label: 'Back to personas', noun: 'persona', onBack: back, ...(at === null && !inHand.missing ? { onPrevious: inHand.onPrevious, onNext: inHand.onNext } : {}) }
            : null
        }
      />
    </Frame>
  )
}
