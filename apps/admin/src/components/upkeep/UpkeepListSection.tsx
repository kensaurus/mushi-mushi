/**
 * FILE: apps/admin/src/components/upkeep/UpkeepListSection.tsx
 * PURPOSE: What the tools found for upkeep (ADR 0161): each entry with the reason it makes no job, if it makes
 *          none, and "Leave this one alone", which later lists keep until somebody says "Put it back".
 */

import { useState } from 'react'
import { Btn, Section } from '../ui'
import { ListRow, ListRows } from '../ui/page-layout'
import { PromptDialog } from '../ConfirmDialog'
import { StatusGlyph } from '../signal/StatusGlyph'
import { consoleDate } from '../../lib/format'
import { useToast } from '../../lib/toast'
import { itemTitle, leaveUpkeepAlone, noJobWords, putUpkeepBack, type UpkeepEntry, type UpkeepView } from '../../lib/upkeep'

const FIRST = 10

interface Props {
  projectId: string
  list: NonNullable<UpkeepView['list']>
  mayChange: boolean
  onChanged: () => void
}

export function UpkeepListSection({ projectId, list, mayChange, onChanged }: Props) {
  const toast = useToast()
  const [all, setAll] = useState(false)
  const [leaving, setLeaving] = useState<UpkeepEntry | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = all ? list.items : list.items.slice(0, FIRST)
  const free = list.items.filter((i) => !i.why).length

  const leave = async (reason: string) => {
    if (!leaving) return
    setBusy(true)
    const res = await leaveUpkeepAlone(projectId, leaving.findingId, reason.trim())
    setBusy(false)
    if (!res.ok) return toast.error('Not saved', res.error?.message ?? 'Try again.')
    setLeaving(null)
    toast.success('Clean-up leaves this one alone')
    onChanged()
  }

  const putBack = async (entry: UpkeepEntry) => {
    setBusy(true)
    const res = await putUpkeepBack(projectId, entry.findingId)
    setBusy(false)
    if (!res.ok) return toast.error('Not saved', res.error?.message ?? 'Try again.')
    toast.success('Clean-up may take this one again')
    onChanged()
  }

  return (
    <Section title="What the tools found" hint="Names, places and sizes from the tools in your project. Clean-up takes one entry at a time.">
      <p className="text-sm text-fg-secondary tabular-nums" data-testid="upkeep-list-line">
        {list.listedOnly
          ? `${list.total} found, from a file somebody gave. Clean-up makes no jobs from such a list.`
          : `${list.total} found, ${free} of them ready for a job.`}{' '}
        From {consoleDate(list.at, { time: true })}.
      </p>
      {list.missing.map((m) => (
        <p key={m} className="wrap-anywhere text-sm text-fg-secondary">{m}</p>
      ))}
      {shown.length > 0 ? (
        <ListRows className="mt-3" aria-label="Entries of the list" data-testid="upkeep-list">
          {shown.map((i) => (
            <ListRow
              key={i.findingId}
              mark={<StatusGlyph tone={i.why ? 'off' : 'info'} />}
              title={itemTitle(i)}
              sub={noJobWords(i) ?? i.files[0]}
              toggleLabel={`More on ${itemTitle(i)}`}
              detail={
                <div className="flex flex-col items-start gap-2 text-sm">
                  <p className="wrap-anywhere text-fg-secondary">{i.files.join(', ')}</p>
                  {mayChange ? (
                    <Btn kind="quiet" size="sm" variant="ghost" disabled={busy} onClick={() => (i.leftAlone ? void putBack(i) : setLeaving(i))}>
                      {i.leftAlone ? 'Put it back' : 'Leave this one alone'}
                    </Btn>
                  ) : null}
                </div>
              }
            />
          ))}
        </ListRows>
      ) : null}
      {list.items.length > FIRST ? (
        <Btn kind="open" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${list.items.length - FIRST} more`}
        </Btn>
      ) : null}
      {all && list.total > list.items.length ? <p className="text-sm text-fg-secondary">{list.total - list.items.length} more are not shown.</p> : null}
      {leaving ? (
        <PromptDialog
          title="Leave this one alone?"
          body={`Clean-up makes no job from it, also when a later list finds it again: ${itemTitle(leaving)}.`}
          label="Why should it stay?"
          placeholder="For example: another repository uses it"
          confirmLabel="Leave it alone"
          confirmKind="save"
          loading={busy}
          validate={(v) => (v.trim().length < 3 || v.trim().length > 300 ? 'Say why, in 3 to 300 characters.' : null)}
          onConfirm={leave}
          onCancel={() => setLeaving(null)}
        />
      ) : null}
    </Section>
  )
}
