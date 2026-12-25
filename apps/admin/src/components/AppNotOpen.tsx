/**
 * FILE: apps/admin/src/components/AppNotOpen.tsx
 * PURPOSE: What stands in place of a page when the address names an app this account can't open
 *          (lib/unopenableApp.ts). It never says whether the app exists, and offers only the way back.
 */

import { useClaimNextStep } from '../lib/useNextStep'
import { ADD_FIRST_APP_LABEL, ADD_FIRST_APP_TO } from '../lib/noAppCopy'
import { useAppPresence } from './NoAppState'
import { Btn, EmptyState } from './ui'

export function AppNotOpen() {
  const none = useAppPresence() === 'none'
  useClaimNextStep('page', true)
  return (
    <div data-testid="app-not-open" role="alert">
      <EmptyState
        title="You can't open this app"
        description="The address names an app that isn't on your list. Ask its team for access, or go back to your own apps."
        action={
          <Btn kind="open" to={none ? ADD_FIRST_APP_TO : '/portfolio'} size="sm" variant="primary">
            {none ? ADD_FIRST_APP_LABEL : 'Your apps'}
          </Btn>
        }
      />
    </div>
  )
}
