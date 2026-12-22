/**
 * FILE: apps/admin/src/components/audit/AuditResource.tsx
 * PURPOSE: The Resource cell of both activity lists (the team's log and your own actions):
 *          what the row is about in words, linked to its report when the row names one. The
 *          stored type and id stay in the hover text. The link is underlined at rest, so it
 *          reads as one without a pointer, and long text wraps instead of being cut off.
 */

import { Link } from 'react-router-dom'
import { auditResourceView } from '../../lib/auditView'

export function AuditResource({ entry }: { entry: Parameters<typeof auditResourceView>[0] }) {
  const view = auditResourceView(entry)
  const className = 'inline-block min-w-40 max-w-full text-xs [overflow-wrap:anywhere]'
  if (!view.href) {
    return (
      <span className={`${className} text-fg-secondary`} title={view.title}>
        {view.label}
      </span>
    )
  }
  return (
    <Link
      to={view.href}
      title={view.title}
      className={`${className} text-link underline underline-offset-2 hover:no-underline`}
      onClick={(event) => event.stopPropagation()}
    >
      {view.label}
    </Link>
  )
}
