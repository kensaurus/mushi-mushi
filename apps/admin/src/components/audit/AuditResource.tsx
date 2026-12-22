/**
 * FILE: apps/admin/src/components/audit/AuditResource.tsx
 * PURPOSE: The Resource cell of both activity lists (the team's log and your own actions):
 *          what the row is about in words, linked to its report when the row names one. The
 *          stored type and id stay in the hover text.
 */

import { Link } from 'react-router-dom'
import { auditResourceView } from '../../lib/auditView'

export function AuditResource({ entry }: { entry: Parameters<typeof auditResourceView>[0] }) {
  const view = auditResourceView(entry)
  const className = 'truncate text-xs text-fg-secondary'
  if (!view.href) {
    return (
      <span className={className} title={view.title}>
        {view.label}
      </span>
    )
  }
  return (
    <Link
      to={view.href}
      title={view.title}
      className={`${className} text-link hover:underline`}
      onClick={(event) => event.stopPropagation()}
    >
      {view.label}
    </Link>
  )
}
