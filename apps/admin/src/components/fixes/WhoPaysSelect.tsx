/**
 * FILE: apps/admin/src/components/fixes/WhoPaysSelect.tsx
 * PURPOSE: "Who pays" on Start a fix, Answer and try again, and Retry.
 *          The account with the most credit left is selected. Each option
 *          is an eligible saved Cursor account by its label and balance.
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
  if (!options.length) return null
  const selected = options.some((o) => o.value === value) ? value : options[0].value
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
