/**
 * FILE: apps/admin/src/components/design/TokenEditor.tsx
 * PURPOSE: The form for a new token value (colour, dimension, duration, number, font family), and the Edit
 *          button that opens it in place where a list of colours is edited on a copy. Submitting only
 *          queues the edit; nothing is sent until it is previewed and confirmed.
 */

import { useState } from 'react'
import type { DesignEditability, DesignToken, TokenEdit } from '../../lib/recipeTypes'
import { Btn, Input } from '../ui'
import { initialEditText, parseEditValue, tokenEditBlocker } from './designTokens'

interface TokenEditFormProps {
  token: DesignToken
  set: string | null
  queued: TokenEdit | undefined
  /** True while a preview or a pull request is on its way, or its result is on screen. */
  locked: boolean
  onQueue: (edit: TokenEdit) => void
  onCancel: () => void
}

export function TokenEditForm({ token, set, queued, locked, onQueue, onCancel }: TokenEditFormProps) {
  const [text, setText] = useState(() => (queued ? (Array.isArray(queued.value) ? queued.value.join(', ') : String(queued.value)) : initialEditText(token)))
  const [error, setError] = useState<string | null>(null)
  const picker = token.type === 'color' && /^#[0-9a-f]{6}$/i.test(text.trim()) ? text.trim() : null

  const submit = () => {
    if (locked) return
    const parsed = parseEditValue(token.type, text)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    onQueue({ path: token.path, value: parsed.value, ...(set ? { set } : {}) })
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            label={`New value for ${token.path}`}
            id={`token-edit-${token.path}`}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setError(null)
            }}
            error={error ?? undefined}
            autoFocus
          />
        </div>
        {picker ? (
          <input
            type="color"
            value={picker}
            onChange={(e) => setText(e.target.value.toUpperCase())}
            className="h-9 w-12 shrink-0 cursor-pointer rounded-sm border border-edge-subtle max-sm:h-11"
            aria-label={`Pick a colour for ${token.path}`}
          />
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Btn kind="save" glyph="plus" size="sm" variant="primary" type="submit" disabled={locked} title={locked ? 'Finish or discard the current change first' : 'Add this edit to the queue'}>
          {queued ? 'Update queued edit' : 'Add to queue'}
        </Btn>
        <Btn kind="quiet" size="sm" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Btn>
      </div>
    </form>
  )
}

interface TokenEditorProps extends Omit<TokenEditFormProps, 'onCancel'> {
  editable: DesignEditability
}

export function TokenEditor({ editable, onQueue, ...form }: TokenEditorProps) {
  const { token, queued, locked } = form
  const [open, setOpen] = useState(false)
  if (!editable.enabled) return null
  const blocker = tokenEditBlocker(token, editable)
  if (blocker) return <p className="text-sm text-fg-secondary">Read-only: {blocker}</p>
  if (open) {
    return (
      <TokenEditForm
        {...form}
        onQueue={(edit) => {
          onQueue(edit)
          setOpen(false)
        }}
        onCancel={() => setOpen(false)}
      />
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Btn kind="save" glyph="edit" size="sm" variant="ghost" type="button" disabled={locked} title={locked ? 'Finish or discard the current change first' : `Edit ${token.path}`} onClick={() => setOpen(true)} aria-label={`Edit ${token.path}`}>
        Edit
      </Btn>
      {queued ? <span className="text-sm text-fg-secondary">Queued</span> : null}
    </div>
  )
}
