/**
 * FILE: apps/admin/src/components/reports/ReporterLineField.tsx
 * PURPOSE: "What the reporter reads" in every close-without-a-fix dialog. A user's report never
 *          closes in silence (owner's review 2026-12-09, P1-E: 20 of 42 closes told the reporter
 *          nothing): the line is prefilled for the reason and editable, or the person ticks
 *          "Don't tell them" and says why. The server keeps either with the close
 *          (custom_metadata.close_notice) and sends the line.
 */

import {
  REPORTER_LINE_MAX,
  REPORTER_SILENT_WHY_MAX,
  closeTakesReporterLine,
  defaultReporterLine,
  type ReporterNoticeChoice,
} from '../../lib/closeReasons'

const INPUT =
  'w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40'

interface Props {
  reason: string
  value: ReporterNoticeChoice
  onChange: (value: ReporterNoticeChoice) => void
  /** Reports being closed: "each reporter" for a bulk close. */
  count?: number
  disabled?: boolean
}

export function ReporterLineField({ reason, value, onChange, count = 1, disabled = false }: Props) {
  if (!closeTakesReporterLine(reason)) return null
  const who = count === 1 ? 'the reporter' : 'each reporter'
  const edited = value.line.trim() !== defaultReporterLine(reason)
  return (
    <div className="space-y-1.5 pt-1.5" data-testid="reporter-line-field">
      {value.tell ? (
        <>
          <label className="block text-xs font-medium text-fg-secondary" htmlFor="reporter-line">
            What {who} reads
          </label>
          <input
            id="reporter-line"
            type="text"
            value={value.line}
            maxLength={REPORTER_LINE_MAX}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, line: e.currentTarget.value })}
            className={INPUT}
            data-testid="reporter-line"
          />
          <p className="text-xs text-fg-muted">
            {edited ? 'Sent as you wrote it.' : 'Sent in their language. Edit it to say more.'} A user's report only; reports from checks have nobody to tell.
          </p>
        </>
      ) : (
        <>
          <label className="block text-xs font-medium text-fg-secondary" htmlFor="reporter-silent-why">
            Why not tell them?
          </label>
          <input
            id="reporter-silent-why"
            type="text"
            value={value.why}
            maxLength={REPORTER_SILENT_WHY_MAX}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, why: e.currentTarget.value })}
            placeholder="For example: a test report from our own team"
            className={INPUT}
            data-testid="reporter-silent-why"
            data-autofocus
          />
          <p className="text-xs text-fg-muted">Kept with the report. Needed to close it without telling {who}.</p>
        </>
      )}
      <label className="flex items-center gap-1.5 text-xs text-fg-secondary">
        <input
          type="checkbox"
          checked={!value.tell}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, tell: !e.currentTarget.checked })}
          data-testid="reporter-dont-tell"
        />
        Don't tell them
      </label>
    </div>
  )
}
