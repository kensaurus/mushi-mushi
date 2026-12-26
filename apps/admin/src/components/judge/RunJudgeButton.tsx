/**
 * FILE: apps/admin/src/components/judge/RunJudgeButton.tsx
 * PURPOSE: "Run judge now" on Triage grading. On a phone it is the first line of the content, in full
 *          words. It answers its own links (`/judge?action=run`): on a phone the button is drawn after the
 *          page, so a page that looks for it would look too early. Such a link only focuses it; a run
 *          spends AI budget and starts with a click and a confirm.
 */

import { useJudgeRunPrefill } from '../../lib/judgeRun'
import { IconPlay } from '../icons'
import { PhoneLead } from '../phone/PhoneBar'
import { Btn } from '../ui'

const BUTTON_ID = 'judge-run-now'

interface Props {
  /** Nothing is graded yet: this is the page's main step. */
  first: boolean
  running: boolean
  onRun: () => void
}

function RunButton({ first, running, onRun }: Props) {
  const sentHere = useJudgeRunPrefill(BUTTON_ID)
  return (
    <Btn
      kind="run"
      size="sm"
      variant={first ? 'primary' : 'ghost'}
      id={BUTTON_ID}
      onClick={onRun}
      disabled={running}
      loading={running}
      leadingIcon={<IconPlay />}
      data-dav-anchor="judge:act"
      className={sentHere ? 'ring-2 ring-brand ring-offset-2 ring-offset-surface' : ''}
    >
      Run judge now
    </Btn>
  )
}

/** `here`: it stands where it is written (the page's empty state), on a phone too. */
export function RunJudgeButton({ here = false, ...props }: Props & { here?: boolean }) {
  if (here) return <RunButton {...props} />
  return (
    <PhoneLead>
      <RunButton {...props} />
    </PhoneLead>
  )
}
