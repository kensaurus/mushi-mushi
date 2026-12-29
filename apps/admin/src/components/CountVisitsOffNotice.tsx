/**
 * FILE: apps/admin/src/components/CountVisitsOffNotice.tsx
 * PURPOSE: What a page of visits says when "Count visits" is off for the app,
 *          in place of zeros or a "set up the SDK" hint.
 */
import { Link } from 'react-router-dom'
import { countVisitsHref } from '../lib/countVisits'
import { Callout } from './ui'

/** The same two words in a line of text, linked to the switch: "App sessions: switched off. Change it →". */
export function CountVisitsSwitchedOff({ what, projectId, onNavigate }: { what: string; projectId: string; onNavigate?: () => void }) {
  return (
    <span data-testid="count-visits-off-line">
      {what}: switched off.{' '}
      <CountVisitsLink projectId={projectId} onNavigate={onNavigate} />
    </span>
  )
}

/** @param onNavigate runs before the page changes, for a list of many apps that first makes this one the active app. */
export function CountVisitsLink({ projectId, onNavigate }: { projectId: string; onNavigate?: () => void }) {
  return (
    <Link to={countVisitsHref(projectId)} onClick={onNavigate} className="whitespace-nowrap text-xs text-link hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:items-center">
      Change it →
    </Link>
  )
}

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
        eventsOnly ? undefined : <CountVisitsLink projectId={projectId} />
      }
    >
      <p className="text-xs">
        This is off on purpose, so there is nothing to fix here. Nothing new is stored for this app.{hasOlder ? ' The numbers below are from before.' : ''}
      </p>
    </Callout>
  )
}
