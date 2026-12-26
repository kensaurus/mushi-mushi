/**
 * FILE: apps/admin/src/components/design/ComponentInventory.tsx
 * PURPOSE: The app's declared component primitives (name + defining file),
 *          matched from mushi.recipe.json's component globs.
 */

import type { DesignComponentEntry } from '../../lib/recipeTypes'

export function ComponentInventory({ components }: { components: readonly DesignComponentEntry[] }) {
  return (
    <article className="@container flex min-w-0 flex-col gap-4" data-testid="design-components">
      <header className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">Components</h3>
        <p className="max-w-reading text-sm text-fg-secondary">
          {components.length > 0 ? 'The parts your screens are built from, and the file each one is in.' : <>None are declared. Name their files in <code>mushi.recipe.json</code> to list them here.</>}
        </p>
      </header>
      {components.length > 0 ? (
        <ul className="flex flex-col">
          {components.map((c) => (
            <li key={`${c.name}:${c.file}`} className="flex flex-col gap-x-4 gap-y-0.5 border-t @md:flex-row @md:items-baseline border-rule-subtle py-2 text-sm">
              <span className="shrink-0 font-medium @md:w-40 text-fg wrap-anywhere">{c.name}</span>
              <span className="min-w-0 text-fg-secondary wrap-anywhere">{c.file}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  )
}
