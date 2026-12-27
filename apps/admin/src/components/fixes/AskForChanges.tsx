/**
 * FILE: apps/admin/src/components/fixes/AskForChanges.tsx
 * PURPOSE: "Ask for changes" on a fix whose pull request is open. The person
 *          writes what to change, and an agent adds it to the same pull
 *          request (MB-007, POST .../fixes/ask). They choose who makes the
 *          changes and, on Cursor, who pays; the account that paid for the
 *          fix is the first choice.
 *
 *          Start over is its own step, reached from this dialog: it closes
 *          the pull request and does the fix again (POST .../fixes/redo),
 *          and says so before anything happens. Nothing else here closes it.
 *          An app that does not continue pull requests yet (release flag
 *          ask_continues_pr) says that before anything is written, and has
 *          no box to send from (report 078fccc7).
 *
 *          A refusal leaves the pull request open and the text in the box.
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, SelectField } from '../ui'
import { WhoPaysField } from './WhoPaysField'
import { WordsCount } from './WordsCount'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import { useEntitlements } from '../../lib/useEntitlements'
import { useWhoPays } from '../../lib/useWhoPays'
import {
  AGENT_WORDS_MAX,
  askForChanges,
  askOptionsPath,
  cloudAgentLabel,
  cloudChoiceLabel,
  fixAgentPath,
  fixRedoHeadline,
  startFixRedo,
  type AskOptions,
  type AskRunner,
  type FixTogetherVia,
} from '../../lib/fixTogether'
import type { FixAttempt } from './types'

interface Props {
  fix: Pick<FixAttempt, 'id' | 'project_id' | 'pr_url' | 'pr_number' | 'pr_state' | 'merged_at'> & { agent?: string | null }
  /** Refresh the list after the changes were sent, or the redo started. */
  onDone?: () => void
  /** A starting text the person edits (the review's findings on the bug page). */
  prefill?: string
  /** At the foot of a phone, beside Merge: a button as tall as a thumb. */
  atFoot?: boolean
}

/** Only a fix with an open (or draft) pull request that has not merged can be changed this way; upkeep never (ADR 0161). @internal Exported for tests. */
export function canAskForChanges(fix: Props['fix']): boolean {
  return fix.agent !== 'upkeep' && !!fix.project_id && !!fix.pr_url && !fix.merged_at && (fix.pr_state === 'open' || fix.pr_state === 'draft')
}

export function AskForChanges({ fix, onDone, prefill, atFoot = false }: Props) {
  const [open, setOpen] = useState(false)
  // Kept here, so closing the dialog or switching to Start over never loses it.
  const [text, setText] = useState(prefill ?? '')
  const { canEditProject } = useEntitlements()
  if (!canEditProject || !canAskForChanges(fix)) return null
  return (
    <>
      {atFoot ? (
        <Btn kind="open" glyph="none" size="md" variant="ghost" className="min-h-11 shrink-0" onClick={() => setOpen(true)} data-testid="fix-ask-for-changes">
          Ask for changes
        </Btn>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-accent hover:text-accent-hover underline"
          data-testid="fix-ask-for-changes"
        >
          Ask for changes
        </button>
      )}
      {open && (
        <AskDialog
          fix={fix}
          projectId={fix.project_id!}
          text={text}
          setText={setText}
          onClose={() => setOpen(false)}
          onSent={() => {
            setOpen(false)
            setText('')
            onDone?.()
          }}
        />
      )}
    </>
  )
}

interface DialogProps {
  fix: Props['fix']
  projectId: string
  text: string
  setText: (v: string) => void
  onClose: () => void
  onSent: () => void
}

/** Mounted only while open: a list renders the button on every row, and reads nothing for it. */
function AskDialog(props: DialogProps) {
  const { fix, projectId, onClose } = props
  const [startOver, setStartOver] = useState(false)
  const options = usePageData<AskOptions>(askOptionsPath(projectId, fix.id), { scope: 'project' })
  if (startOver) return <StartOverDialog {...props} options={options.data ?? null} onBack={() => setStartOver(false)} />
  // Only a server that says it continues gets the box. Any other answer (an older server's too) would be refused after it was written.
  if (options.data) {
    return options.data.continues === true
      ? <ContinueDialog {...props} options={options.data} onStartOver={() => setStartOver(true)} />
      : <CannotContinueDialog {...props} refused={options.data.refused} onStartOver={() => setStartOver(true)} />
  }
  return (
    <ConfirmDialog title="Ask for changes" confirmLabel="Try again" confirmKind="bring" confirmDisabled={!options.error} onCancel={onClose} onConfirm={() => options.reload()}>
      {options.error ? (
        <p className="mt-3 text-xs text-danger" role="alert" data-testid="fix-ask-options-error">Mushi Mushi could not check this pull request. It is still open.</p>
      ) : (
        <p className="mt-3 text-xs text-fg-muted" role="status">Checking this pull request…</p>
      )}
    </ConfirmDialog>
  )
}

const prName = (fix: Props['fix']) => (fix.pr_number ? `pull request #${fix.pr_number}` : 'the pull request')

/** The other way out, always named with what it does. */
function StartOverLine({ fix, disabled, onStartOver }: { fix: Props['fix']; disabled?: boolean; onStartOver: () => void }) {
  return (
    <p className="text-xs text-fg-muted">
      Wrong approach?{' '}
      <button type="button" disabled={disabled} onClick={onStartOver} className="underline hover:text-fg" data-testid="fix-ask-start-over">
        Start over
      </button>{' '}
      closes {prName(fix)} and does the fix again.
    </p>
  )
}

/** This app's agents cannot add to an open pull request yet: said first, with nothing to fill in and nothing to send. */
function CannotContinueDialog({ fix, refused, onClose, onStartOver }: DialogProps & { refused?: string; onStartOver: () => void }) {
  return (
    <ConfirmDialog
      title="Ask for changes"
      body={refused ?? `Mushi Mushi cannot add changes to ${prName(fix)} yet. It stays open.`}
      cancelLabel="Close"
      hideConfirm
      onCancel={onClose}
      onConfirm={onClose}
    >
      <div className="mt-3" data-testid="fix-ask-unavailable">
        {refused ? null : <StartOverLine fix={fix} onStartOver={onStartOver} />}
      </div>
    </ConfirmDialog>
  )
}

function ContinueDialog({ fix, projectId, text, setText, onClose, onSent, options, onStartOver }: DialogProps & { options: AskOptions; onStartOver: () => void }) {
  const toast = useToast()
  const lanes = options.lanes ?? []
  const first = options.runner === 'worker' ? lanes.find((l) => l.id === options.laneId && l.ready)?.id : options.runner
  // 'cursor_cloud', 'builtin' or a worker lane's id; '' until the person chooses.
  const [who, setWho] = useState<string>(first ?? '')
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<{ message: string; startOver: boolean } | null>(null)
  const pays = useWhoPays({ open: true, projectId, agent: who === 'cursor_cloud' ? 'cursor_cloud' : 'other', targetRepoId: options.repoId, startWith: options.startWith })
  const pr = prName(fix)
  const trimmed = text.trim()

  const submit = async () => {
    setBusy(true)
    setRefused(null)
    const runner: AskRunner = who === 'cursor_cloud' || who === 'builtin' ? who : 'worker'
    const res = await askForChanges(projectId, {
      fixId: fix.id,
      answer: trimmed,
      runner,
      ...(runner === 'worker' ? { laneId: who } : {}),
      ...(runner === 'cursor_cloud' && pays.cursorKeyId ? { cursorKeyId: pays.cursorKeyId } : {}),
    })
    setBusy(false)
    if (!res.ok) return setRefused(res)
    const name = runner === 'cursor_cloud' ? 'Cursor' : runner === 'builtin' ? "Mushi Mushi's fixer" : `Your worker${res.lane ? ` ${res.lane}` : ''}`
    // One neutral line for a change request and a question alike (live test run 3: a question that asked for no
    // change was told "Changes sent … adds them"). Telling the two apart from the words would be guesswork.
    toast.success(`Sent to ${name} on ${pr}`, `It stays open until ${name} is done.`)
    onSent()
  }

  const oldLanes = lanes.filter((l) => !l.ready)

  return (
    <ConfirmDialog
      title="Ask for changes"
      body={`An agent adds your changes to ${pr}, on the same branch. The pull request stays open. Mushi Mushi does not quote you on GitHub.`}
      confirmLabel="Send the changes"
      confirmKind="fix"
      loading={busy}
      confirmDisabled={!trimmed || trimmed.length > AGENT_WORDS_MAX || !who || !pays.ready}
      onCancel={onClose}
      onConfirm={() => submit()}
    >
      <div className="mt-3 space-y-2">
        <WhatToChange id={fix.id} text={text} setText={setText} />
        <SelectField label="Who makes the changes" value={who} onChange={(e) => setWho(e.currentTarget.value)} data-testid="fix-ask-who">
          {who === '' ? <option value="" disabled>Choose who makes the changes</option> : null}
          <option value="cursor_cloud">Cursor</option>
          {lanes.map((l) => (
            <option key={l.id} value={l.id} disabled={!l.ready}>
              {l.ready ? `Your worker ${l.name}` : `Your worker ${l.name} (update its Mushi Mushi CLI first)`}
            </option>
          ))}
          {options.builtin ? <option value="builtin">Mushi Mushi&apos;s fixer</option> : null}
        </SelectField>
        {oldLanes.length ? (
          <p className="text-xs text-fg-muted" data-testid="fix-ask-old-lanes">
            {oldLanes.map((l) => l.name).join(', ')} {oldLanes.length === 1 ? 'needs' : 'need'} a newer Mushi CLI to continue a pull request.{' '}
            <Link to="/pipeline" className="underline hover:text-fg">Update it on Fixes → Progress → Workers</Link>
          </p>
        ) : null}
        <WhoPaysField who={pays} />
        {refused ? (
          <p className="text-xs text-danger" role="alert" data-testid="fix-ask-refused">
            {refused.message}
            {refused.startOver ? ' Start over, below, closes it and does the fix again.' : ''}
          </p>
        ) : null}
        <StartOverLine fix={fix} disabled={busy} onStartOver={onStartOver} />
      </div>
    </ConfirmDialog>
  )
}

/** Closes the pull request and does the fix again. Only reached by choosing it; `onBack` returns to Ask for changes. */
function StartOverDialog({ fix, projectId, text, setText, onClose, onSent, onBack, options }: DialogProps & { onBack: () => void; options: AskOptions | null }) {
  const toast = useToast()
  const [via, setVia] = useState<FixTogetherVia>('auto')
  const [busy, setBusy] = useState(false)
  const agent = usePageData<{ agent?: string | null }>(fixAgentPath(projectId), { scope: 'project' }).data?.agent
  // The redo runs in the cloud when the person picks it, or when no worker of theirs made the fix (known only
  // from ask-options). There it spends on Cursor too, so the person chooses who pays (lead, 2026-12-07).
  const cloud = via === 'cloud' || (options?.continues === true && !options.laneId)
  const pays = useWhoPays({ open: true, projectId, agent: cloud ? 'project' : 'other', targetRepoId: options?.repoId, startWith: options?.startWith })
  const pr = prName(fix)
  const trimmed = text.trim()

  const submit = async () => {
    if (!trimmed) return
    setBusy(true)
    const res = await startFixRedo(projectId, fix.id, trimmed, { via, ...(cloud && pays.cursorKeyId ? { cursorKeyId: pays.cursorKeyId } : {}) })
    setBusy(false)
    if (!res.ok) {
      // The server checks everything before it closes the PR: a refusal leaves it open.
      toast.error('Not started', res.message)
      return
    }
    const line = fixRedoHeadline(res.data)
    if (res.data.groups.length) toast.success('Redoing the fix', `${line} The new pull request shows up on Fixes.`)
    else toast.error('Closed, but nothing started', line)
    onSent()
  }

  return (
    <ConfirmDialog
      title="Start over"
      body={`This closes ${pr} and starts again from the base branch.`}
      details="Mushi Mushi's comment on GitHub does not quote you."
      confirmLabel="Close it and redo the fix"
      confirmKind="fix"
      tone="danger"
      loading={busy}
      confirmDisabled={!trimmed || trimmed.length > AGENT_WORDS_MAX || !pays.ready}
      onBack={onBack}
      onCancel={onClose}
      onConfirm={() => submit()}
    >
      <div className="mt-3 space-y-2">
        <WhatToChange id={fix.id} text={text} setText={setText} />
        <fieldset className="space-y-1 text-xs text-fg-secondary">
          <legend className="font-medium">Who redoes it</legend>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`ask-via-${fix.id}`} checked={via === 'auto'} onChange={() => setVia('auto')} data-testid="fix-ask-via-auto" />
            The worker that made it ({cloudAgentLabel(agent) ?? "the app's cloud agent"} if none did)
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`ask-via-${fix.id}`} checked={via === 'cloud'} onChange={() => setVia('cloud')} data-testid="fix-ask-via-cloud" />
            <span data-testid="fix-ask-cloud-label">{cloudChoiceLabel(agent)}</span>
          </label>
        </fieldset>
        <WhoPaysField who={pays} />
      </div>
    </ConfirmDialog>
  )
}

function WhatToChange({ id, text, setText }: { id: string; text: string; setText: (v: string) => void }) {
  return (
    <>
      <label className="block text-xs font-medium text-fg-secondary" htmlFor={`ask-${id}`}>
        What to change
      </label>
      <textarea
        id={`ask-${id}`}
        value={text}
        rows={5}
        onChange={(e) => setText(e.currentTarget.value)}
        placeholder="For example: keep the Playwright server, pinned to 0.0.86 with its arguments. Remove only Bash(*). No new guard script."
        className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        data-testid="fix-ask-for-changes-text"
        data-autofocus
      />
      <WordsCount text={text}>The agent reads it as your decision for this fix. It never widens what the agent may touch.</WordsCount>
    </>
  )
}
