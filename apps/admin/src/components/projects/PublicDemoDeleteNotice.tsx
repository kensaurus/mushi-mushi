/**
 * FILE: apps/admin/src/components/projects/PublicDemoDeleteNotice.tsx
 * PURPOSE: What "Delete app" shows for the public demo app instead of the type-the-slug dialog
 *          (user-walk UW-14, 2026-12-06). The demo's key powers the docs /connect try-it page
 *          (lib/publicDemo.ts), so the server refuses its delete (409 PUBLIC_DEMO_PROJECT); the
 *          console says why up front and offers no Delete button.
 */

import { Btn } from '../ui'
import { Modal } from '../Modal'

const PUBLIC_DEMO_DELETE_TEXT =
  "This is the public demo app. The docs /connect page sends its try-it reports here with this app's key, so it cannot be deleted."

export function PublicDemoDeleteNotice({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <Modal
      open
      onClose={onClose}
      title={`${name} cannot be deleted`}
      size="sm"
      footer={
        <div className="flex justify-end">
          <Btn kind="quiet" variant="primary" onClick={onClose} data-testid="public-demo-delete-close">
            Close
          </Btn>
        </div>
      }
    >
      <p className="text-2xs text-fg-secondary leading-snug" data-testid="public-demo-delete-notice">
        {PUBLIC_DEMO_DELETE_TEXT}
      </p>
    </Modal>
  )
}
