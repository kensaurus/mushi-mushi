/**
 * FILE: apps/admin/src/components/fixes/WhoPaysSelect.tsx
 * PURPOSE: "Who pays" on Start a fix, Answer and try again, and Retry.
 *          Default is Mushi picks. Each other option is a healthy saved
 *          Cursor account by its label and the credit it has left.
 */

import { whoPaysOptions, type WhoPaysAccount } from '../../lib/whoPaysChoice'

export function WhoPaysSelect({
  accounts,
  value,
  onChange,
}: {
  accounts: readonly WhoPaysAccount[]
  value: string
  onChange: (id: string) => void
}) {
  const options = whoPaysOptions(accounts)
  if (options.length < 2) return null
  const selected = options.some((o) => o.value === value) ? value : 'auto'
  return (
    <label className="mt-3 flex flex-col gap-1 text-xs text-fg-secondary">
      <span className="font-medium">Who pays</span>
      <select
        data-testid="who-pays"
        aria-label="Who pays"
        value={selected}
        onChange={(e) => onChange(e.currentTarget.value)}
        className="input text-xs"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}
