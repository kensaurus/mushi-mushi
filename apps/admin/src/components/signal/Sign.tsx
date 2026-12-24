/**
 * FILE: apps/admin/src/components/signal/Sign.tsx
 * PURPOSE: Draws a status character as a shape. The tables that name a state (lib/chipTone.ts,
 *          lib/opsView.ts and so on) keep their character; this is the one place that puts it on the
 *          screen. As a letter it came out in another size in each browser and font: on an Android
 *          phone "●" was a fifth wider and cut the end off "Medium" (2026-12-23).
 *
 *          The colour is the text's own. Decorative: the word beside it names the state. A character
 *          with no drawing stays a letter.
 */

import type { ReactNode } from 'react'

const line = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const

const DRAWING: Record<string, ReactNode> = {
  '▲': <path d="M6 1 11.5 11H.5z" fill="currentColor" />,
  '▶': <path d="M2.5 1 11 6 2.5 11z" fill="currentColor" />,
  '▼': <path d="M6 11 .5 1h11z" fill="currentColor" />,
  '◆': <path d="M6 .5 11.5 6 6 11.5.5 6z" fill="currentColor" />,
  '◇': <path d="M6 1.4 10.6 6 6 10.6 1.4 6z" {...line} strokeWidth="1.5" />,
  '●': <circle cx="6" cy="6" r="4.5" fill="currentColor" />,
  '○': <circle cx="6" cy="6" r="4.2" {...line} strokeWidth="1.5" />,
  '◐': <><circle cx="6" cy="6" r="4.2" {...line} strokeWidth="1.5" /><path d="M6 1.8a4.2 4.2 0 0 1 0 8.4z" fill="currentColor" /></>,
  '◌': <circle cx="6" cy="6" r="4.2" {...line} strokeWidth="1.5" strokeDasharray="1.6 2.6" />,
  '■': <path d="M1.5 1.5h9v9h-9z" fill="currentColor" />,
  '☐': <path d="M1.8 1.8h8.4v8.4H1.8z" {...line} strokeWidth="1.5" />,
  '✓': <path d="M2 6.4 4.8 9.2 10 2.8" {...line} strokeWidth="1.8" />,
  '✕': <path d="M2.6 2.6l6.8 6.8M9.4 2.6 2.6 9.4" {...line} strokeWidth="1.8" />,
  '◷': <><circle cx="6" cy="6" r="4.6" {...line} strokeWidth="1.4" /><path d="M6 3.3V6l1.9 1.3" {...line} strokeWidth="1.4" /></>,
  '⊘': <><circle cx="6" cy="6" r="4.4" {...line} strokeWidth="1.5" /><path d="M3 9 9 3" {...line} strokeWidth="1.5" /></>,
  '◉': <><circle cx="6" cy="6" r="4.7" {...line} strokeWidth="1.4" /><circle cx="6" cy="6" r="2" fill="currentColor" /></>,
  '⑂': <><path d="M3 4.2v3.6M3 4.4c0 2.4 1.6 3 4.4 3" {...line} strokeWidth="1.4" /><circle cx="3" cy="2.4" r="1.6" fill="currentColor" /><circle cx="3" cy="9.6" r="1.6" fill="currentColor" /><circle cx="9" cy="7.4" r="1.6" fill="currentColor" /></>,
  '⚠': <path d="M6 1.2 11.2 10.6H.8zM6 4.8v2.6M6 9v.1" {...line} strokeWidth="1.3" />,
}
// The same state written with another character.
DRAWING['✗'] = DRAWING['✕']
DRAWING['×'] = DRAWING['✕']

export function Sign({ char, label, textless = false, className = '' }: {
  char: string
  /** Its name, where no word stands beside it. */
  label?: string
  /** Leaves its character out of the page's text, where that text is the state's word alone. */
  textless?: boolean
  className?: string
}) {
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const }
  const drawing = DRAWING[char.trim()]
  if (!drawing) return <span {...a11y} className={className}>{char}</span>
  return (
    <svg viewBox="0 0 12 12" {...a11y} data-sign={char.trim()} className={`inline-block size-2.5 shrink-0 ${className}`}>
      {/* Which sign this is, for whoever reads the page's text (tests, copied markup); never read out. */}
      {label || textless ? null : <desc>{char}</desc>}
      {drawing}
    </svg>
  )
}
