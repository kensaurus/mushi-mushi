/**
 * FILE: apps/admin/src/components/bug/BugTale.tsx
 * PURPOSE: The bug as a story of three parts: what somebody tried, what should have happened, what happened
 *          instead (lib/bugTale). One under the other in a pane; side by side once each has the room of a line.
 */

import type { BugTale as Tale } from '../../lib/bugTale'
import { IconCheck, IconClose } from '../icons'
import { InfoHint } from '../ui/fields'
import { ClampedText } from './ClampedText'

export function BugTale({ tale }: { tale: Tale }) {
  return (
    <dl className="bug-tale" data-testid="bug-tale">
      {tale.tried ? (
        <div data-part="tried">
          <dt>Tried <InfoHint content="Mushi Mushi read this out of the report. The report's own words are under Evidence." /></dt>
          <dd><ClampedText text={tale.tried} /></dd>
        </div>
      ) : null}
      {tale.should ? (
        <div data-part="should">
          <dt><IconCheck size={14} /> Should</dt>
          <dd><ClampedText text={tale.should} /></dd>
        </div>
      ) : null}
      {tale.got ? (
        <div data-part="got">
          <dt><IconClose size={14} /> Got</dt>
          <dd><ClampedText text={tale.got} /></dd>
        </div>
      ) : null}
    </dl>
  )
}
