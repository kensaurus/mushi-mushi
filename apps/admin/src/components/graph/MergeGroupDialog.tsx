/**
 * FILE: apps/admin/src/components/graph/MergeGroupDialog.tsx
 * PURPOSE: Move every report of one group into another one of the same app. The number in the warning is
 *          the group's own count, because a merge cannot be undone.
 */

import { useState } from 'react'
import { groupName, type BugGroup } from '../../lib/bugGroups'
import { pluralizeWithCount } from '../../lib/format'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { Modal } from '../Modal'
import { Btn, SelectField } from '../ui'

interface Props {
  /** The group to empty; null keeps the dialog closed. */
  group: BugGroup | null
  groups: readonly BugGroup[]
  onClose: () => void
  onMerged: (into: string) => void
}

export function MergeGroupDialog({ group, groups, onClose, onMerged }: Props) {
  const toast = useToast()
  const [target, setTarget] = useState('')
  const [merging, setMerging] = useState(false)
  const others = group ? groups.filter((g) => g.id !== group.id && g.project_id === group.project_id) : []
  const close = () => { setTarget(''); onClose() }

  async function merge() {
    if (!group || !target) return
    setMerging(true)
    const res = await apiFetch(`/v1/admin/groups/${group.id}/merge`, { method: 'POST', body: JSON.stringify({ targetGroupId: target }) })
    setMerging(false)
    if (!res.ok) {
      toast.push({ tone: 'error', message: apiErrorMessage(res.error, 'The merge failed. Try again.') })
      return
    }
    toast.push({ tone: 'success', message: 'Groups merged' })
    setTarget('')
    onMerged(target)
  }

  return (
    <Modal
      open={group !== null}
      size="md"
      title="Merge into another group"
      onClose={close}
      dismissible={!merging}
      footer={
        <>
          <Btn kind="quiet" variant="cancel" onClick={close} disabled={merging}>Cancel</Btn>
          <Btn kind="save" variant="primary" glyph="merge" onClick={() => void merge()} disabled={merging || !target} loading={merging} data-primary>Merge groups</Btn>
        </>
      }
    >
      {group ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium text-fg wrap-break-word">{groupName(group).name}</p>
          <p className="text-sm text-fg-secondary" data-testid="graph-merge-warning">
            All {group.members} reports move into the group you pick. This group is deleted, and that cannot be undone.
          </p>
          <SelectField label="Move them into" value={target} onChange={(e) => setTarget(e.currentTarget.value)} disabled={others.length === 0}>
            <option value="">{others.length === 0 ? 'This app has no other group' : 'Pick a group'}</option>
            {others.map((g) => (
              <option key={g.id} value={g.id}>{groupName(g).name} ({pluralizeWithCount(g.members, 'report')})</option>
            ))}
          </SelectField>
        </div>
      ) : null}
    </Modal>
  )
}
