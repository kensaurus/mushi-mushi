/**
 * FILE: apps/admin/src/components/design/DirectionChangeDrawer.tsx
 * PURPOSE: One change to the art directions (Design system › Directions): make another direction the
 *          active one, or copy one into a new folder. Both show the diff first and then open a draft pull
 *          request; neither edits the direction's own files. It cannot be closed while the pull request
 *          is being opened, so its link is never lost.
 */

import type { DesignDirection } from '../../lib/recipeTypes'
import { Drawer } from '../Drawer'
import { Btn } from '../ui'
import { DesignChangePreview } from './DesignChangePreview'
import { DuplicateDirectionForm, type DuplicateRequest } from './DuplicateDirectionForm'
import { changeLocksInputs, type DesignChangeState } from './useDesignChange'

export function DirectionChangeDrawer({ kind, direction, existingNames, change, onActivate, onDuplicate, onConfirm, onDiscard, onClose }: {
  kind: 'activate' | 'duplicate'
  direction: DesignDirection
  existingNames: readonly string[]
  change: DesignChangeState
  onActivate: () => void
  onDuplicate: (req: DuplicateRequest) => void
  onConfirm: () => void
  /** Throws the preview away: a copy goes back to its form, everything else is over. */
  onDiscard: () => void
  onClose: () => void
}) {
  const busy = change.phase === 'submitting'
  return (
    <Drawer padded open onClose={onClose} dismissible={!busy} title={kind === 'activate' ? `Set active: ${direction.displayName}` : `Duplicate: ${direction.displayName}`} width="lg">
      <div className="flex flex-col gap-4 text-sm">
        {kind === 'activate' ? (
          <>
            <p className="max-w-reading text-fg-secondary">Points <code>mushi.recipe.json</code> at <code>directions/{direction.name}/</code>. The direction&apos;s own files stay as they are.</p>
            {change.phase === 'idle' ? <span><Btn kind="open" size="sm" variant="primary" onClick={onActivate}>Preview changes</Btn></span> : null}
          </>
        ) : (
          // Stays mounted while the preview runs, so a failed preview keeps what was typed.
          <div hidden={change.phase !== 'idle' && change.phase !== 'error'}>
            <DuplicateDirectionForm source={direction} existingNames={existingNames} locked={changeLocksInputs(change)} onSubmit={onDuplicate} onCancel={onClose} />
          </div>
        )}
        <DesignChangePreview state={change} onConfirm={onConfirm} onDiscard={onDiscard} />
      </div>
    </Drawer>
  )
}
