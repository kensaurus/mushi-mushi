/**
 * FILE: apps/admin/src/components/ui/CodeBlock.tsx
 * PURPOSE: Code a person may want, never code in their way (console IA rule 6, r13). Collapsed
 *          by default behind its title and line count ("View SQL · 342 lines"); open, it shows the
 *          first `maxLines` lines in CodePanel with "Show all N lines"; Copy always copies the
 *          whole code. Security's proposed migration printed hundreds of lines inline
 *          (owner, 2026-12-07). check:long-code sends raw `<pre>` blocks here.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { CodePanel } from '../CodePanel'
import { CopyButton } from './fields'

export interface CodeBlockProps {
  /** What the code is, as the toggle names it: "View SQL", "View the prompt". */
  title: string
  code: string
  /** Highlighting and the panel's language tag. */
  language?: string
  /** Open on first render. Only for code that is the point of the view, never on a status page. */
  defaultOpen?: boolean
  /** Lines shown before "Show all N lines". */
  maxLines?: number
  'data-testid'?: string
}

export const CODE_BLOCK_MAX_LINES = 20

const linesWord = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`

export function CodeBlock({ title, code, language = 'text', defaultOpen = false, maxLines = CODE_BLOCK_MAX_LINES, 'data-testid': testId }: CodeBlockProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [all, setAll] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const bodyId = useId()
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  // A new draft starts over: "Copied" and "Show all" belonged to the old text.
  const [shownCode, setShownCode] = useState(code)
  if (shownCode !== code) {
    setShownCode(code)
    setAll(false)
    setCopied(false)
    setCopyFailed(false)
  }

  const lines = code.replace(/\n+$/, '').split('\n')
  const long = lines.length > maxLines
  const shown = long && !all ? lines.slice(0, maxLines).join('\n') : lines.join('\n')

  const copyAll = () => {
    const failed = () => setCopyFailed(true)
    if (!navigator.clipboard?.writeText) return failed()
    void navigator.clipboard.writeText(code).then(() => {
      setCopyFailed(false)
      setCopied(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    }, failed)
  }

  return (
    <div className="text-sm" data-testid={testId ?? 'code-block'}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-fg-secondary hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 rounded-sm"
          data-testid="code-block-toggle"
        >
          <span aria-hidden="true" className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
          {title}
          <span className="text-fg-faint">· {linesWord(lines.length)}</span>
        </button>
        {!open && <CopyButton onCopy={copyAll} copied={copied} label={`Copy: ${title}`} copiedLabel="Copied" />}
      </div>
      {copyFailed && <p role="alert" className="mt-1 text-xs text-danger" data-testid="code-block-copy-failed">Copy failed. Open it, show all the lines, and copy them by hand.</p>}
      {open && (
        <div id={bodyId} className="mt-1.5">
          <CodePanel label={title} language={language} code={shown} onCopy={copyAll} copied={copied} />
          {long && (
            <button
              type="button"
              onClick={() => setAll((v) => !v)}
              className="mt-1 text-2xs text-fg-muted hover:text-fg underline underline-offset-2"
              data-testid="code-block-all"
            >
              {all ? `Show the first ${maxLines}` : `Show all ${linesWord(lines.length)}`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
