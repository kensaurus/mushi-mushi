/**
 * FILE: apps/admin/src/components/fixes/AskForChanges.tsx
 * PURPOSE: "Ask for changes" on a fix whose pull request is open (2026-12-05).
 *          The person writes what to change; Mushi closes the PR and does
 *          the fix again for the same reports (a combined fix stays
 *          combined), by default on the worker lane that made it, with the
 *          text in the agent's prompt (POST /v1/admin/projects/:id/fixes/redo).
 *
 *          Before this, a PR that was close but wrong (live: a Solo Boss MCP
 *          fix removed a tool the owner wanted kept) could only be merged,
 *          closed, or fixed by hand: the console had no way to tell the
 *          worker what to change.
 *
 *          A refusal (the lane's CLI is too old, a safety stop, GitHub did
 *          not close it) leaves the PR open and the text in the box.
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import {
  ASK_FOR_CHANGES_MAX,
  cloudAgentLabel,
  cloudChoiceLabel,
  fixAgentPath,
  fixRedoHeadline,
  startFixRedo,
  type FixTogetherVia,
} from '../../lib/fixTogether'
import type { FixAttempt } from './types'

interface Props {
  fix: Pick<FixAttempt, 'id' | 'project_id' | 'pr_url' | 'pr_number' | 'pr_state' | 'merged_at'>
  /** Refresh the list after the PR closed and the redo started. */
  onDone?: () => void
}

/** Only a fix with an open (or draft) pull request that has not merged can be redone this way. @internal Exported for tests. */
export function canAskForChanges(fix: Props['fix']): boolean {
  return !!fix.project_id && !!fix.pr_url && !fix.merged_at && (fix.pr_state === 'open' || fix.pr_state === 'draft')
}

export function AskForChanges({ fix, onDone }: Props) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [via, setVia] = useState<FixTogetherVia>('auto')
  const [busy, setBusy] = useState(false)
  // Read only once the dialog is open: a list renders this on every row.
  const agentPage = usePageData<{ agent?: string | null }>(open && fix.project_id ? fixAgentPath(fix.project_id) : null, { scope: 'project' })
  const agent = agentPage.data?.agent
  if (!canAskForChanges(fix)) return null
  const pr = fix.pr_number ? `pull request #${fix.pr_number}` : 'the pull request'
  const trimmed = text.trim()

  const submit = async () => {
    if (!trimmed || !fix.project_id) return
    setBusy(true)
    const res = await startFixRedo(fix.project_id, fix.id, trimmed, { via })
    setBusy(false)
    if (!res.ok) {
      // The server checks everything before it closes the PR: a refusal leaves it open.
      toast.error('Not started', res.message)
      return
    }
    setOpen(false)
    setText('')
    const line = fixRedoHeadline(res.data)
    if (res.data.groups.length) toast.success('Redoing the fix', `${line} The new pull request shows up on Fixes.`)
    else toast.error('Closed, but nothing started', line)
    onDone?.()
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-accent hover:text-accent-hover underline"
        data-testid="fix-ask-for-changes"
      >
        Ask for changes
      </button>
      {open && (
        <ConfirmDialog
          title="Ask for changes"
          body={`This closes ${pr} and starts again from the base branch. Write what to change: the new fix covers the same findings, with your words. The comment Mushi leaves on GitHub does not quote you.`}
          confirmLabel="Close it and redo the fix"
          loading={busy}
          confirmDisabled={!trimmed || trimmed.length > ASK_FOR_CHANGES_MAX}
          onCancel={() => setOpen(false)}
          onConfirm={() => submit()}
        >
          <div className="mt-3 space-y-2">
            <label className="block text-xs font-medium text-fg-secondary" htmlFor={`ask-${fix.id}`}>
              What to change
            </label>
            <textarea
              id={`ask-${fix.id}`}
              value={text}
              rows={5}
              maxLength={ASK_FOR_CHANGES_MAX}
              onChange={(e) => setText(e.currentTarget.value)}
              placeholder="For example: keep the Playwright server, pinned to 0.0.86 with its arguments. Remove only Bash(*). No new guard script."
              className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              data-testid="fix-ask-for-changes-text"
            />
            <p className="text-xs text-fg-muted">
              {trimmed.length}/{ASK_FOR_CHANGES_MAX}. The agent reads it as your decision for this fix. It never widens what the agent may touch.
            </p>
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
          </div>
        </ConfirmDialog>
      )}
    </>
  )
}
