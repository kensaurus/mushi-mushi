/**
 * FILE: apps/admin/src/components/bug/SureAndWhy.tsx
 * PURPOSE: The two questions under a bug's story, side by side: how sure is it that it happens (lib/bugSure, in
 *          steps, with the kinds of evidence behind it), and why does it break. What nobody knows is said in
 *          words; nothing is drawn for it.
 */

import { SIGN_HINT, SIGN_LABEL, type SignKind } from '../../lib/assessment'
import type { BugCauseWord } from '../../lib/bugLook'
import type { BugSure } from '../../lib/bugSure'
import { docsUrl } from '../../lib/docsUrl'
import { EVIDENCE_DOCS_PATH } from '../evidence/EvidenceLadder'
import { IconCamera, IconChat, IconTerminal } from '../icons'
import { ClampedText } from './ClampedText'

const SIGN_ICON: Record<SignKind, typeof IconChat> = { symbol: IconChat, icon: IconCamera, index: IconTerminal }

const WHY: Record<BugCauseWord, { word: string; line: string | null }> = {
  none: { word: 'Not known yet', line: 'The title is what was reported. Nobody has looked into the cause.' },
  weak: { word: 'Only a weak clue', line: null },
  likely: { word: 'Likely, not confirmed', line: null },
  check: { word: 'The check says why', line: 'A check of Mushi Mushi found this, and it names the cause itself.' },
}

export function SureAndWhy({ sure, signs, cause, why, place = null, failed = false, as: Heading = 'h4' }: {
  sure: BugSure | null
  /** The kinds of evidence with the report; null while it is not read. */
  signs: readonly SignKind[] | null
  cause: BugCauseWord
  /** The cause itself, when there is one to read. */
  why: string | null
  /** The file an audit names (lib/bugLook auditPlace). */
  place?: string | null
  /** Mushi Mushi tried to find the cause and could not finish. */
  failed?: boolean
  /** Under the page's title, or under the panel's. */
  as?: 'h3' | 'h4'
}) {
  const known = cause === 'check' && place ? { word: 'The audit says where', line: 'An audit read the code and names the place:' } : WHY[cause]
  return (
    <div className="bug-sure-why" data-testid="bug-sure-why">
      <section>
        <Heading>
          How sure it happens{' '}
          <a href={docsUrl(EVIDENCE_DOCS_PATH)} target="_blank" rel="noopener noreferrer" className="bug-sure-help tap" aria-label="How Mushi Mushi counts evidence (opens the docs)" title="How this is counted">?</a>
        </Heading>
        <p className="bug-answer" data-testid="bug-how-sure">{sure?.word ?? 'Not rated yet'}</p>
        {sure ? (
          <p className="bug-steps" data-steps={`${sure.step} of ${sure.of}`} data-testid="bug-sure-steps">
            <span className="sr-only">{sure.step ? `Step ${sure.step} of ${sure.of}.` : `None of ${sure.of} steps yet.`}</span>
            {Array.from({ length: sure.of }, (_, i) => <span key={i} aria-hidden="true" data-on={i < sure.step || undefined} />)}
          </p>
        ) : null}
        {signs ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary" data-testid="bug-signs">
            {/* A finding read in the code has words and no sign: what it rests on is said instead. */}
            {sure?.of === 3 && sure.hint ? sure.hint : signs.length === 0 ? 'No words, picture or trace came with it.' : signs.map((s) => {
              const Icon = SIGN_ICON[s]
              return <span key={s} className="inline-flex items-center gap-1.5" title={SIGN_HINT[s]}><Icon size={14} />{SIGN_LABEL[s]}</span>
            })}
          </p>
        ) : null}
        {sure?.contradiction ? <p className="text-sm text-fg" data-testid="bug-signs-disagree">The signs disagree: {sure.contradiction}</p> : null}
      </section>
      <section>
        <Heading>Why it breaks</Heading>
        <p className="bug-answer" data-testid="bug-why-word">{known.word}</p>
        {why ? <ClampedText text={why} className="text-sm text-fg" /> : (
          <p className="text-sm text-fg">{failed ? 'Mushi Mushi tried to find the cause and could not finish.' : known.line}{!failed && place && cause === 'check' ? <> <code className="wrap-anywhere">{place}</code></> : null}</p>
        )}
      </section>
    </div>
  )
}
