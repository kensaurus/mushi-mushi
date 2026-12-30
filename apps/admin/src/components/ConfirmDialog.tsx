/**
 * FILE: apps/admin/src/components/ConfirmDialog.tsx
 * PURPOSE: Themed replacement for window.confirm + window.prompt
 *
 *          The browser-native dialogs are jarring on a dark themed app,
 *          can't carry destructive-action affordances, and break Playwright
 *          smoke tests. This file ships two declarative components that
 *          drop into the shared Modal primitive for consistent focus-trap,
 *          scroll-lock, and Esc-close behaviour.
 */

import { useRef, useState, type ReactNode } from 'react'
import type { ButtonKind } from '../lib/buttonKind'
import { Btn } from './ui'
import { Modal } from './Modal'

/** The buttons stand clear of the text. On a phone they share the sheet's width, so the thumb reaches both. */
const BUTTONS = 'flex justify-end gap-2 pt-3 phone:gap-3 phone:[&>[data-dialog-button]]:flex-auto phone:[&>[data-dialog-button]]:min-h-11'

type ConfirmTone = 'default' | 'danger'

interface ConfirmDialogProps {
  title: string
  body?: string
  /** Exactly what the action touches (keys, repos, PRs), rendered under the body. */
  details?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  tone?: ConfirmTone
  loading?: boolean
  /** Keep the confirm button disabled (e.g. until a count has loaded). */
  confirmDisabled?: boolean
  onConfirm: () => void | Promise<void>
  onCancel: () => void
  /** A step back to the dialog before this one, beside Cancel (e.g. Start over back to Ask for changes). */
  onBack?: () => void
  backLabel?: string
  /**
   * What kind of action the confirm is (lib/buttonKind.ts): `send` for a merge or a message,
   * `run` or `fix` when it starts paid work, `destructive` only when it removes or stops something.
   * Required with `tone="danger"` (check:button-kinds): "Retry 7" once showed a bin.
   */
  confirmKind?: ButtonKind
  /** Extra controls between the body and the buttons (e.g. a choice to confirm with). */
  children?: React.ReactNode
  /** Nothing to confirm (a viewer): only the cancel button, labelled cancelLabel. */
  hideConfirm?: boolean
  /** The focus starts on Cancel, so Enter pressed twice on the button that asked does not confirm. */
  focusCancel?: boolean
}

export function ConfirmDialog({
  title,
  body,
  details,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'default',
  loading = false,
  confirmDisabled = false,
  confirmKind,
  onCancel,
  onConfirm,
  onBack,
  backLabel = 'Back',
  children,
  hideConfirm = false,
  focusCancel = false,
}: ConfirmDialogProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null)

  return (
    <DialogShell title={title} onCancel={onCancel} dismissible={!loading}>
      {body && <p className="text-sm text-fg-secondary">{body}</p>}
      {details && <div className="text-xs text-fg-secondary">{details}</div>}
      {children}
      <div ref={wrapperRef} className={BUTTONS}>
        {onBack ? (
          // A quiet link, left of the buttons (console-design): the red confirm stays on one line at 390.
          <Btn kind="quiet" variant="link" size="sm" className="mr-auto self-center" onClick={onBack} disabled={loading} data-testid="confirm-dialog-back">
            {backLabel}
          </Btn>
        ) : null}
        <Btn data-dialog-button data-autofocus={focusCancel ? '' : undefined} kind="quiet" variant="ghost" onClick={onCancel} disabled={loading}>
          {cancelLabel}
        </Btn>
        {hideConfirm ? null : (
          <Btn
            data-dialog-button
            data-primary
            kind={confirmKind}
            variant={tone === 'danger' || confirmKind === 'destructive' ? 'destructive' : 'primary'}
            onClick={() => void onConfirm()}
            loading={loading}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </Btn>
        )}
      </div>
    </DialogShell>
  )
}

interface PromptDialogProps {
  title: string
  body?: string
  label: string
  /** Initial value pre-filled in the input. */
  defaultValue?: string
  placeholder?: string
  confirmLabel?: string
  cancelLabel?: string
  /** Optional input type — defaults to 'text'. Pass 'number' for counts. */
  inputType?: 'text' | 'number'
  /** Validate before submit. Return null when valid, or an error to show. */
  validate?: (value: string) => string | null
  loading?: boolean
  /** What kind of action the confirm is (lib/buttonKind.ts). */
  confirmKind?: ButtonKind
  onConfirm: (value: string) => void | Promise<void>
  onCancel: () => void
}

export function PromptDialog({
  title,
  body,
  label,
  defaultValue = '',
  placeholder,
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
  inputType = 'text',
  validate,
  loading = false,
  confirmKind,
  onConfirm,
  onCancel,
}: PromptDialogProps) {
  const [value, setValue] = useState(defaultValue)
  const [validationError, setValidationError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (loading) return
    const trimmed = value.trim()
    const error = validate ? validate(trimmed) : null
    if (error) {
      setValidationError(error)
      return
    }
    setValidationError(null)
    void onConfirm(trimmed)
  }

  return (
    <DialogShell title={title} onCancel={onCancel} dismissible={!loading}>
      <form onSubmit={handleSubmit} className="space-y-3">
        {body && <p className="text-sm text-fg-secondary">{body}</p>}
        <label className="block text-sm font-medium text-fg-secondary">
          {label}
          <input
            ref={inputRef}
            type={inputType}
            value={value}
            placeholder={placeholder}
            onChange={(e) => {
              setValue(e.currentTarget.value)
              if (validationError) setValidationError(null)
            }}
            disabled={loading}
            className="mt-1 w-full bg-surface-overlay border border-edge-subtle rounded-sm px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 disabled:opacity-60"
          />
        </label>
        {validationError && (
          <p role="alert" className="text-sm text-danger">
            {validationError}
          </p>
        )}
        <div className={BUTTONS}>
          <Btn data-dialog-button kind="quiet" type="button" variant="ghost" onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Btn>
          <Btn data-dialog-button kind={confirmKind} variant={confirmKind === 'destructive' ? 'destructive' : 'primary'} type="submit" data-primary loading={loading}>
            {confirmLabel}
          </Btn>
        </div>
      </form>
    </DialogShell>
  )
}

interface DialogShellProps {
  title: string
  children: React.ReactNode
  onCancel: () => void
  dismissible?: boolean
}

function DialogShell({ title, children, onCancel, dismissible = true }: DialogShellProps) {
  return (
    <Modal open onClose={onCancel} title={title} size="sm" dismissible={dismissible}>
      <div className="space-y-3">{children}</div>
    </Modal>
  )
}
