/**
 * FILE: apps/admin/src/components/design/TokenFilesPane.tsx
 * PURPOSE: The files the tokens are read from (Design system): the real problems in them, then the format
 *          notes (tokens in an older form that are still read correctly) as counts per kind with one prompt
 *          for all of them (owner, 2026-11-19), and where and when they were read.
 */

import { pluralizeWithCount } from '../../lib/format'
import type { DesignPlaneResponse, RecipeHistoryEntry } from '../../lib/recipeTypes'
import { STATUS_WORD_MARK, STATUS_WORD_TEXT } from '../../lib/statusWords'
import { CopyPromptButton } from '../gates/CopyFixPromptButton'
import { isFormatNote } from '../recipe/recipeIssueLabels'
import { RecipeIssueList } from '../recipe/RecipeIssueList'
import { StatusPill } from '../signal/StatusMark'
import { PanePart } from '../split/PanePart'
import { RelativeTime } from '../ui'
import { Details } from '../ui/Details'
import { formatNoteGroups, formatNotesPrompt } from './designFindings'
import { readProblem, tokenFilesState } from './designStates'

const SOURCE_LABEL: Record<RecipeHistoryEntry['source'], string> = {
  repo_file: 'your repo',
  ci_ingest: 'a CI push',
  derived: 'derived data',
  connector: 'a connector',
}

export function TokenFilesPane({ design }: { design: DesignPlaneResponse }) {
  const word = tokenFilesState(design)
  const notes = design.issues.filter(isFormatNote)
  const problems = design.issues.filter((i) => !isFormatNote(i))
  const snap = design.snapshot
  const source = snap && Object.prototype.hasOwnProperty.call(SOURCE_LABEL, snap.source) ? SOURCE_LABEL[snap.source] : snap?.source
  const blocked = readProblem(design)
  return (
    <article className="flex min-w-0 flex-col gap-4" data-testid="token-files">
      <header className="flex min-w-0 flex-col gap-1.5">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-secondary">
          <StatusPill status={STATUS_WORD_MARK[word.state]} label={STATUS_WORD_TEXT[word.state]} />
          {snap ? (
            <span>
              Read from {source} <RelativeTime value={snap.capturedAt} />
              {snap.commitSha ? <> on commit <code title={snap.commitSha}>{snap.commitSha.slice(0, 7)}</code></> : null}
            </span>
          ) : null}
        </p>
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">Token files</h3>
        {snap ? (
          <p className="max-w-reading text-sm text-fg-secondary">
            {design.manifest.present && design.manifest.path ? <><code>{design.manifest.path}</code> names the files. </> : null}
            {design.activeSet ? <>The set in use is <code>{design.activeSet}</code>.</> : null}
          </p>
        ) : (
          <p className="max-w-reading text-sm text-fg-secondary">No token was read yet. Name your token files in <code>mushi.recipe.json</code>, then check for drift.</p>
        )}
        {blocked ? <p className="max-w-reading text-sm text-fg">{blocked}</p> : null}
        {design.lastError ? <p role="alert" className="max-w-reading text-sm text-fg">The newest read or scan failed <RelativeTime value={design.lastError.at} />, so what you see here is older.</p> : null}
      </header>

      {problems.length > 0 ? (
        <PanePart title="Problems to fix">
          <RecipeIssueList issues={problems} />
        </PanePart>
      ) : null}
      {notes.length > 0 ? (
        <PanePart title="Format notes">
          <p className="max-w-reading text-sm text-fg-secondary">{pluralizeWithCount(notes.length, 'token')} {notes.length === 1 ? 'is' : 'are'} written in an older format and still read correctly.</p>
          <ul className="flex max-w-reading flex-col" data-testid="token-format-notes">
            {formatNoteGroups(notes).map((k) => (
              <li key={k.code} className="flex items-baseline justify-between gap-4 border-b border-rule-subtle py-2 text-sm last:border-b-0" title={k.code}>
                <span className="text-fg">{k.label}</span>
                <span className="tabular-nums text-fg-secondary">{k.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
          <span><CopyPromptButton text={formatNotesPrompt(notes)} label="Fix all: copy prompt" title="Copy a prompt that rewrites these tokens in the current format, values unchanged" testId="token-notes-fix" /></span>
          <Details summary="Every note"><RecipeIssueList issues={notes} /></Details>
        </PanePart>
      ) : null}
      {design.issues.length === 0 && snap ? <p className="text-sm text-fg-secondary">Nothing to fix in them.</p> : null}
    </article>
  )
}
