import type { ComponentProps, ComponentType } from 'react'

/** Every docs table: one that is wider than the text scrolls in its own frame, never over "On this page". */
export function DocsTable({ as: Table = 'table', ...props }: ComponentProps<'table'> & { as?: 'table' | ComponentType<ComponentProps<'table'>> }) {
  return (
    <div className="docs-table">
      <Table {...props} />
    </div>
  )
}
