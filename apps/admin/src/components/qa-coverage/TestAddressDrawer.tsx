/**
 * FILE: apps/admin/src/components/qa-coverage/TestAddressDrawer.tsx
 * PURPOSE: Change the page a scheduled test opens first. A form of its own, so the test's pane only reads.
 */

import { useState } from 'react'
import { Drawer } from '../Drawer'
import { Btn, Input } from '../ui'
import { url as urlValidator } from '../../lib/validators'

export function TestAddressDrawer({ value, saving, onSave, onClose }: {
  value: string | null
  saving: boolean
  onSave: (next: string | null) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(value ?? '')
  const next = draft.trim()
  const wrong = next ? urlValidator({ optional: true })(next) : null
  return (
    <Drawer open onClose={onClose} title="The page it opens" width="md" padded>
      <form
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          if (!wrong && next !== (value ?? '')) onSave(next || null)
        }}
      >
        <Input
          label="Page address (target URL)"
          type="url"
          inputMode="url"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="https://yourapp.com/pricing"
          name="qa-test-address"
          autoComplete="off"
        />
        <p className={wrong ? 'text-danger' : 'text-fg-secondary'} role={wrong ? 'alert' : undefined}>
          {wrong ? wrong.message : 'The test opens this page first. Empty: it takes the address in its text, or your app’s own.'}
        </p>
        <div>
          <Btn kind="save" size="sm" variant="primary" type="submit" loading={saving} disabled={saving || Boolean(wrong) || next === (value ?? '')}>
            Save address
          </Btn>
        </div>
      </form>
    </Drawer>
  )
}
