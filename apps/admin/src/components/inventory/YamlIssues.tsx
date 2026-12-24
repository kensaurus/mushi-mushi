/**
 * FILE: apps/admin/src/components/inventory/YamlIssues.tsx
 * PURPOSE: What the check of a map file refused, line by line, on Map file and in a draft's review.
 */

export interface YamlIssue {
  path?: string
  message?: string
}

const FIRST = 12

export function YamlIssues({ title, issues }: { title: string; issues: readonly YamlIssue[] }) {
  return (
    <div role="alert" className="flex max-w-reading flex-col gap-1 text-sm" data-testid="yaml-issues">
      <p className="font-semibold text-danger">{title}</p>
      {issues.length === 0 ? (
        <p className="text-fg">The check named no line. Look for a missing schema_version or a broken indent.</p>
      ) : (
        <ul className="flex list-disc flex-col gap-0.5 pl-4 text-fg">
          {issues.slice(0, FIRST).map((issue, i) => (
            <li key={i} className="wrap-break-word">
              {issue.path ? <><code className="wrap-anywhere">{issue.path}</code>: </> : null}
              {issue.message ?? 'not valid'}
            </li>
          ))}
        </ul>
      )}
      {issues.length > FIRST ? <p className="text-fg-secondary">And {issues.length - FIRST} more.</p> : null}
    </div>
  )
}
