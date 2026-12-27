/**
 * FILE: apps/admin/src/components/portfolio/WorstApps.tsx
 * PURPOSE: The answer to "Which app needs me first?": the worst apps that need you, one line
 *          each, worst first, with what is wrong and one way in. The first line holds the page's
 *          one filled button and names the app. The table below it has every app and number.
 *          A row carries its app's highlight key, so its table row lights with it.
 */

import { Btn } from '../ui'
import { IconCheck } from '../icons'
import { ProjectFavicon } from '../ProjectFavicon'
import { StatusGlyph } from '../signal/StatusGlyph'
import { useLinked } from '../signal/linkedHighlight'
import { ACTION_LABEL, appKey, appsNeedingYou, clearSentence, type AppSignals } from '../../lib/appSignals'
import { appLink, openApp } from '../../lib/openApp'
import type { IconFor } from './AppIconChips'

/** Rows before the table takes over; a phone shows one, so the table is in view. */
const SHOWN = 3

function WorstApp({ app, first, filled, iconFor }: { app: AppSignals; first: boolean; filled: boolean; iconFor: IconFor }) {
  const { projectId, name } = app.card
  const [top, ...rest] = app.reasons
  const link = useLinked([appKey(projectId)], appKey(projectId), true)
  const critical = app.tier === 0 || (app.ciFailsToday?.value ?? 0) > 0
  const open = { to: appLink(top!.to, projectId), onClick: () => openApp(projectId) }
  return (
    <li
      {...link}
      className={`${link.className} min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:bg-surface-hover ${first ? 'flex' : 'hidden @xl:flex'}`}
      data-testid={`worst-app-${projectId}`}
      data-severity={critical ? 'critical' : 'serious'}
    >
      <StatusGlyph tone={critical ? 'danger' : 'warn'} className={first ? 'size-4!' : 'mx-0.5'} />
      <ProjectFavicon {...iconFor(projectId)} size={first ? 24 : 20} />
      <div className="min-w-0 flex-1 basis-48">
        <button type="button" className={`max-w-full truncate text-left leading-snug text-fg focus-visible:underline focus-visible:outline-none ${first ? 'text-base font-semibold' : 'text-sm font-medium'}`} aria-pressed={link['data-pinned'] ?? false} title="Pin: light this app up in the table">
          {name}
        </button>
        <p className="text-sm leading-snug text-fg-secondary">
          <span className="font-semibold text-fg">{sentenceStart(top!.short)}</span>
          {rest.slice(0, 3).map((r) => (
            <span key={r.id}> · {r.short}</span>
          ))}
        </p>
      </div>
      <span className="ml-auto shrink-0" onClick={(e) => e.stopPropagation()}>
        <Btn kind="open" size="sm" variant={fill(filled)} {...open}>
          {first ? `Fix ${name}` : ACTION_LABEL[top!.id]}
        </Btn>
      </span>
    </li>
  )
}

const sentenceStart = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Only the worst app's button is filled, and not when Kenji's note holds that button. */
const fill = (filled: boolean) => (filled ? 'primary' : 'ghost')

export function WorstApps({ ranked, iconFor, saidAbove = false }: { ranked: readonly AppSignals[]; iconFor: IconFor; /** Kenji's note over the page says the worst app and how many need you (ADR 0167). */ saidAbove?: boolean }) {
  const needing = appsNeedingYou(ranked)
  if (needing.length === 0) {
    return (
      <p className="flex items-center gap-2 py-2 text-sm font-semibold text-fg" role="status" data-testid="worst-apps-clear">
        <IconCheck size={15} className="text-ok" />
        {clearSentence(ranked)}
      </p>
    )
  }
  return (
    <div className="@container" data-testid="worst-apps">
      <h2 className="text-sm font-semibold text-fg">
        {saidAbove ? 'Worst first' : `${needing.length} of ${ranked.length} ${ranked.length === 1 ? 'app' : 'apps'} ${needing.length === 1 ? 'needs' : 'need'} you`}
      </h2>
      <ul className="divide-rule-subtle @xl:divide-y">
        {needing.slice(0, SHOWN).map((r, i) => (
          <WorstApp key={r.card.projectId} app={r} first={i === 0} filled={i === 0 && !saidAbove} iconFor={iconFor} />
        ))}
      </ul>
    </div>
  )
}
