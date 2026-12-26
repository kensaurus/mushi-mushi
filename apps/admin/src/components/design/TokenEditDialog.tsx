/**
 * FILE: apps/admin/src/components/design/TokenEditDialog.tsx
 * PURPOSE: A new value for one token (Design system). It only adds the edit to the queue; nothing is sent
 *          until the queue is previewed and confirmed.
 */

import type { DesignToken, TokenEdit } from '../../lib/recipeTypes'
import { Modal } from '../Modal'
import { TokenEditForm } from './TokenEditor'

export function TokenEditDialog({ token, set, queued, locked, onQueue, onClose }: {
  token: DesignToken
  set: string | null
  queued: TokenEdit | undefined
  locked: boolean
  onQueue: (edit: TokenEdit) => void
  onClose: () => void
}) {
  return (
    <Modal open onClose={onClose} title={`Edit ${token.path}`} size="sm">
      <TokenEditForm token={token} set={set} queued={queued} locked={locked} onQueue={onQueue} onCancel={onClose} />
    </Modal>
  )
}
