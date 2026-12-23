/**
 * FILE: apps/admin/src/components/CountVisitsOffNotice.tsx
 * PURPOSE: What a page of visits says when "Count visits" is off for the app,
 *          in place of zeros or a "set up the SDK" hint.
 */
import { Link } from 'react-router-dom'
import { countVisitsHref } from '../lib/countVisits'
import { Callout } from './ui'

interface Props {
  projectId: string
  /** Numbers from before the switch are still on the page. */
  hasOlder: boolean
  /** Visits are counted, product events alone are off. That switch has no control in the console. */
  eventsOnly?: boolean
}

export function CountVisitsOffNotice({ projectId, hasOlder, eventsOnly = false }: Props) {
  return (
    <Callout
      tone="info"
      label={eventsOnly ? 'Product events are switched off' : 'Count visits is switched off'}
      data-testid="count-visits-off"
      action={
        eventsOnly ? undefined : (
          <Link to={countVisitsHref(projectId)} className="whitespace-nowrap text-xs text-link hover:underline">
            Change it →
          </Link>
        )
      }
    >
      <p className="text-xs">
        Nothing new is stored for this app.{hasOlder ? ' The numbers below are from before.' : ''}
      </p>
    </Callout>
  )
}
