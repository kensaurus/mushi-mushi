/**
 * FILE: apps/admin/src/components/design/CssScopeColumns.tsx
 * PURPOSE: The app's CSS custom properties, one column per scope (`:root`,
 *          a theme block, or a declared selector such as the light/dark
 *          modes). Each row is the variable, its value, and a swatch from the
 *          server-computed `hex` (data only). Columns stack in a narrow pane; long
 *          selectors and values wrap instead of widening the page.
 */

import { Badge } from '../ui'
import type { DesignPlaneResponse } from '../../lib/recipeTypes'

type CssScope = DesignPlaneResponse['cssScopes'][number]

const KIND_LABEL: Record<CssScope['kind'], string> = {
  root: ':root',
  theme: '@theme',
  declared: 'Declared scope',
}

export function CssScopeColumns({ scopes }: { scopes: CssScope[] }) {
  if (scopes.length === 0) return null
  return (
    <article className="@container flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">CSS variables</h3>
        <p className="max-w-reading text-sm text-fg-secondary">What each part of your stylesheet sets, for example light and dark.</p>
      </header>
      <div
        className={`grid grid-cols-1 gap-x-6 gap-y-4 ${scopes.length > 1 ? '@lg:grid-cols-2' : ''} ${scopes.length > 2 ? '@4xl:grid-cols-3' : ''}`}
        data-testid="css-scopes"
      >
        {scopes.map((scope, i) => (
          <div
            key={`${scope.path}|${scope.selector}|${i}`}
            className="flex min-w-0 flex-col gap-2 border-t border-rule-subtle pt-2"
            data-testid="css-scope"
          >
            <header className="flex flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 break-all font-mono text-sm font-semibold text-fg">{scope.selector}</code>
                {(KIND_LABEL[scope.kind] ?? scope.kind) !== scope.selector ? <Badge tone={scope.kind === 'declared' ? 'info' : 'neutral'}>{KIND_LABEL[scope.kind] ?? scope.kind}</Badge> : null}
              </span>
              <span className="break-all text-sm text-fg-secondary">{scope.path}</span>
            </header>
            {scope.vars.length === 0 ? (
              <p className="text-sm text-fg-secondary">No variables in this scope.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {scope.vars.map((v) => (
                  <li key={v.name} className="flex min-w-0 items-start gap-2 text-sm">
                    {v.hex ? (
                      <span
                        className="mt-0.5 h-4 w-4 shrink-0 rounded-sm border border-edge"
                        style={{ background: v.hex }}
                        role="img"
                        aria-label={`Swatch ${v.hex}`}
                      />
                    ) : (
                      <span className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="break-all text-fg">{v.name}</span>
                      <span className="break-all text-fg-secondary">{v.value}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </article>
  )
}
