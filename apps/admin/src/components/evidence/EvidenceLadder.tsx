/**
 * FILE: apps/admin/src/components/evidence/EvidenceLadder.tsx
 * PURPOSE: How much evidence a judgement stands on (ADR 0133), drawn instead of written:
 *            - five rising bars, Guess → Confirmed live, filled up to the level, with its name;
 *            - the three kinds of sign as icons (words, picture, trace), solid when the report
 *              carries one, faint when it does not;
 *            - a ≠ mark when two kinds disagree (how a "numbers don't agree" breakdown shows);
 *            - a "?" that opens the public page on why Mushi Mushi shows evidence, not a model's
 *              own percentage.
 *          Owner, 2026-12-08: "they are all text wall … make them graphical or easy to grasp".
 *          One accessible name carries the whole state, so a screen reader hears one sentence.
 */

import { EVIDENCE_LABEL, EVIDENCE_LEVELS, SIGN_HINT, SIGN_KINDS, SIGN_LABEL, evidenceSentence } from '../../lib/assessment'
import { docsUrl } from '../../lib/docsUrl'
import { IconCamera, IconChat, IconTerminal } from '../icons'

type Level = (typeof EVIDENCE_LEVELS)[number]
type Sign = (typeof SIGN_KINDS)[number]

export interface EvidenceLadderValue {
  level: Level
  qualifier: string | null
  signs: readonly Sign[]
  contradiction: string | null
}

/**
 * The public page behind the "?" (docs/experience/confidence.md, published).
 * @internal Exported for tests.
 */
export const EVIDENCE_DOCS_PATH = '/concepts/evidence-not-confidence'

const SIGN_ICON: Record<Sign, typeof IconChat> = { symbol: IconChat, icon: IconCamera, index: IconTerminal }

/** Bar heights in px, rising: the ladder reads as "more evidence" before its words are read. */
const BAR_HEIGHT = [4, 6, 8, 10, 12] as const

/** Filled bars get a stronger tone from Reproduced on: proof, not just signs. */
function fillClass(level: Level): string {
  return EVIDENCE_LEVELS.indexOf(level) >= 3 ? 'bg-ok' : 'bg-info'
}

/**
 * "Two kinds of evidence agree (words, picture)": the sentence the drawing stands for.
 * @internal Exported for tests.
 */
export function ladderLabel(v: EvidenceLadderValue): string {
  const signs = v.signs.map((s) => SIGN_LABEL[s].toLowerCase())
  const base = `${evidenceSentence({ label: EVIDENCE_LABEL[v.level], qualifier: v.qualifier })}${signs.length ? ` (${signs.join(', ')})` : ''}`
  return v.contradiction ? `${base}. Two kinds disagree: ${v.contradiction}` : base
}

export function EvidenceLadder({
  value,
  showSigns = true,
  showWords = true,
  showHelp = true,
  className = '',
  testId = 'evidence-ladder',
}: {
  value: EvidenceLadderValue
  /** The three sign icons; off in a dense list cell. */
  showSigns?: boolean
  /** The level's name beside the bars; off where a heading already says it. */
  showWords?: boolean
  showHelp?: boolean
  className?: string
  testId?: string
}) {
  const index = EVIDENCE_LEVELS.indexOf(value.level)
  const fill = fillClass(value.level)
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 align-middle ${className}`} data-testid={testId} data-level={value.level}>
      <span role="img" aria-label={`Evidence: ${ladderLabel(value)}`} title={`Evidence: ${ladderLabel(value)}`} className="inline-flex items-end gap-px">
        {EVIDENCE_LEVELS.map((lvl, i) => (
          <span
            key={lvl}
            aria-hidden="true"
            className={`w-0.75 rounded-xs ${i <= index ? fill : 'bg-edge'}`}
            style={{ height: BAR_HEIGHT[i] }}
            data-filled={i <= index ? 'true' : undefined}
          />
        ))}
      </span>
      {showWords ? (
        <span className="truncate text-xs font-medium text-fg" aria-hidden="true">
          {evidenceSentence({ label: EVIDENCE_LABEL[value.level], qualifier: value.qualifier })}
        </span>
      ) : null}
      {showSigns ? (
        <span className="inline-flex items-center gap-0.5" aria-hidden="true" data-testid={`${testId}-signs`}>
          {SIGN_KINDS.map((kind) => {
            const Icon = SIGN_ICON[kind]
            const has = value.signs.includes(kind)
            return (
              <span
                key={kind}
                title={`${SIGN_LABEL[kind]}: ${has ? SIGN_HINT[kind] : 'none on this report'}`}
                className={has ? 'text-fg-secondary' : 'text-fg-faint opacity-50'}
                data-sign={kind}
                data-present={has ? 'true' : 'false'}
              >
                <Icon size={12} />
              </span>
            )
          })}
        </span>
      ) : null}
      {value.contradiction ? (
        <span className="text-xs font-semibold text-warn" title={`Two kinds disagree: ${value.contradiction}`} aria-hidden="true" data-testid={`${testId}-contradiction`}>
          ≠
        </span>
      ) : null}
      {showHelp ? (
        <a
          href={docsUrl(EVIDENCE_DOCS_PATH)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border border-edge text-2xs leading-none text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
          aria-label="Why Mushi Mushi shows evidence, not a percentage (opens the docs)"
          title="Why evidence, not a percentage"
        >
          ?
        </a>
      ) : null}
    </span>
  )
}
