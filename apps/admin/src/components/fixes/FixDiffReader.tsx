/**
 * The fix PR's diff inside the console (ADR 0132): a high-risk AI fix merges
 * only after a person read it. Open for a minute, this view is recorded as a
 * read (one request, kind only, never who) and `onRead` lets the merge dialog
 * ask the server again. Reviewing on GitHub counts too.
 */

import { useEffect, useState } from 'react'
import { fetchFixDiff, type FixDiff } from '../../lib/diffRead'
import { useViewAttention } from '../../lib/fixViewAttention'

/** A minute and a second: the server counts a view of a minute or more. */
const DIFF_READ_MS = 61_000

function lineTone(line: string): string {
  if (line.startsWith('+') && !line.startsWith('+++')) return 'text-ok'
  if (line.startsWith('-') && !line.startsWith('---')) return 'text-danger'
  if (line.startsWith('@@')) return 'text-fg-faint'
  return 'text-fg-secondary'
}

export function FixDiffReader({ fixId, prUrl, onRead }: { fixId: string; prUrl: string; onRead?: () => void }) {
  const [diff, setDiff] = useState<FixDiff | null>(null)
  const [error, setError] = useState<string | null>(null)
  useViewAttention(fixId, { sendAfterMs: DIFF_READ_MS, onSent: onRead })

  useEffect(() => {
    let live = true
    void fetchFixDiff(fixId).then((res) => {
      if (!live) return
      if (res.ok) setDiff(res.diff)
      else setError(res.error)
    })
    return () => {
      live = false
    }
  }, [fixId])

  const filesUrl = `${prUrl.replace(/\/+$/, '')}/files`
  return (
    <section aria-label="The diff" data-testid="fix-diff-reader" className="mt-2 rounded-sm border border-edge-subtle bg-surface">
      {error ? (
        <p className="p-2 text-2xs text-fg-muted">
          {error}{' '}
          <a href={filesUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
            Open it on GitHub
          </a>
        </p>
      ) : !diff ? (
        <p className="p-2 text-2xs text-fg-muted">Loading the diff…</p>
      ) : (
        <div className="max-h-72 overflow-auto">
          {diff.files.map((f) => (
            <div key={f.filename} className="border-b border-edge-subtle last:border-b-0">
              <p className="sticky top-0 flex items-center justify-between gap-2 bg-surface-raised px-2 py-1 text-2xs text-fg">
                <code className="truncate" title={f.filename}>{f.filename}</code>
                <span className="shrink-0 tabular-nums">
                  <span className="text-ok">+{f.additions}</span> <span className="text-danger">−{f.deletions}</span>
                </span>
              </p>
              {f.patch ? (
                <pre className="px-2 py-1 text-2xs leading-snug whitespace-pre-wrap break-all">
                  {f.patch.split('\n').map((line, i) => (
                    <span key={i} className={`block ${lineTone(line)}`}>{line || ' '}</span>
                  ))}
                </pre>
              ) : (
                <p className="px-2 py-1 text-2xs text-fg-muted">No diff from GitHub (binary or too large).</p>
              )}
            </div>
          ))}
          {!diff.complete && (
            <p className="p-2 text-2xs text-fg-muted">
              More files than the console shows.{' '}
              <a href={filesUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                Read the rest on GitHub
              </a>
            </p>
          )}
        </div>
      )}
    </section>
  )
}
