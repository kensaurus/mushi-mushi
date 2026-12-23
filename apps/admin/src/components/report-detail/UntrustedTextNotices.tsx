// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Kenji Sakuramoto

/**
 * FILE: apps/admin/src/components/report-detail/UntrustedTextNotices.tsx
 * PURPOSE: The warnings about what a report's own text says to an AI, above the
 *          button that copies the fix prompt, so they are read first. Each place
 *          links to the row that shows the original text (its anchor opens it).
 */
import { Fragment } from 'react'
import { Callout } from '../ui'
import type { ReportDetail } from './types'

/** The Evidence row that shows a place's text; a place with no row of its own stays words. */
const ROW: Record<string, string> = { description: 'report-user-report', console: 'report-console-logs', network: 'report-network' }

function Places({ places }: { places: string[] }) {
  return places.map((place, i) => (
    <Fragment key={place}>
      {i > 0 ? ', ' : ''}
      {ROW[place] ? <a href={`#${ROW[place]}`} className="font-medium text-link underline">{place}</a> : place}
    </Fragment>
  ))
}

/** Characters nobody sees, written out: what was hidden from a person is what they came to read. */
export function showHiddenCharacters(text: string): string {
  return text.replace(/[\p{Cf}\u{E0000}-\u{E007F}]/gu, (c) => {
    const code = c.codePointAt(0)!
    // The tag block repeats ASCII, unseen: its letters are the message.
    return code > 0xe001f && code < 0xe007f ? String.fromCharCode(code - 0xe0000) : `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`
  })
}

export function UntrustedTextNotices({ report }: { report: Pick<ReportDetail, 'ai_addressed_text' | 'risky_command_text' | 'agent_file_text'> }) {
  const { ai_addressed_text: ai, risky_command_text: risky, agent_file_text: file } = report
  return (
    <>
      {ai && (
        <Callout tone="warn" label="Text written for an AI" data-testid="report-ai-text">
          Found in the <Places places={ai.places} />
          {ai.hidden ? ' (partly hidden)' : ''}. Read it before you give this bug to a coding agent.
        </Callout>
      )}
      {risky && (
        <Callout tone="warn" label="Risky command in this report" data-testid="report-risky-command">
          Found in the <Places places={risky.places} />. Your coding agent should not run it.
        </Callout>
      )}
      {file && (
        <Callout tone="warn" label="Asks for a file that steers coding agents" data-testid="report-agent-file">
          Found in the <Places places={file.places} />. Decide first if you want that change.
        </Callout>
      )}
    </>
  )
}
