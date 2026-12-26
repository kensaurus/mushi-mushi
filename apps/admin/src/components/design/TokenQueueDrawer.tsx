/**
 * FILE: apps/admin/src/components/design/TokenQueueDrawer.tsx
 * PURPOSE: The token edits waiting to be sent (Design system): remove some, preview them as one diff, and
 *          confirm exactly that diff into a draft pull request. The queue and the preview belong to the
 *          page, so closing the drawer drops nothing.
 */

import type { TokenEdit } from '../../lib/recipeTypes'
import { Drawer } from '../Drawer'
import { Btn } from '../ui'
import { DesignChangePreview } from './DesignChangePreview'
import { editKey, formatEditValue } from './designTokens'
import { changeLocksInputs, type DesignChangeState } from './useDesignChange'

interface TokenQueueDrawerProps {
  edits: readonly TokenEdit[]
  change: DesignChangeState
  onRemove: (edit: TokenEdit) => void
  onClear: () => void
  onPreview: () => void
  onConfirm: () => void
  onDiscard: () => void
  onClose: () => void
}

export function TokenQueueDrawer({ edits, change, onRemove, onClear, onPreview, onConfirm, onDiscard, onClose }: TokenQueueDrawerProps) {
  // Also locked while a pull request is on screen: "Done" closes it and clears the queue.
  const busy = changeLocksInputs(change)
  const wait = 'Finish or discard the current change first'
  return (
    <Drawer padded open onClose={onClose} title="Queued token edits" width="lg">
      <div className="flex flex-col gap-4 text-sm">
        {edits.length > 0 ? (
          <ul className="flex flex-col">
            {edits.map((e) => (
              <li key={editKey(e)} className="flex items-center justify-between gap-3 border-b border-rule-subtle py-2 first:pt-0 last:border-b-0">
                <span className="min-w-0 wrap-anywhere">
                  <span className="font-medium text-fg">{e.path}</span>
                  <span className="text-fg-secondary"> to {formatEditValue(e.value)}{e.set ? `, in the set ${e.set}` : ''}</span>
                </span>
                <Btn kind="destructive" size="sm" variant="ghost" className="shrink-0" onClick={() => onRemove(e)} disabled={busy} title={busy ? wait : `Remove the edit to ${e.path}`}>
                  Remove
                </Btn>
              </li>
            ))}
          </ul>
        ) : change.phase === 'idle' ? (
          <p className="text-fg-secondary">No edit is waiting.</p>
        ) : null}
        {edits.length > 0 && change.phase !== 'submitted' ? (
          <div className="flex flex-wrap items-center gap-2">
            {/* Once the diff is there, opening the pull request is the next step. */}
            <Btn kind="open" size="sm" variant={change.phase === 'previewed' || change.phase === 'submitting' ? 'ghost' : 'primary'} onClick={onPreview} loading={change.phase === 'previewing'} disabled={busy} title={busy ? wait : 'Preview the diff before anything is written'}>
              Preview changes
            </Btn>
            <Btn kind="destructive" size="sm" variant="ghost" onClick={onClear} disabled={busy} title={busy ? wait : 'Remove every queued edit'}>
              Clear queue
            </Btn>
          </div>
        ) : null}
        <DesignChangePreview state={change} onConfirm={onConfirm} onDiscard={onDiscard} />
      </div>
    </Drawer>
  )
}
