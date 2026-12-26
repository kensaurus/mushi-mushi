/**
 * FILE: apps/admin/src/components/design/DirectionCard.tsx
 * PURPOSE: One art direction on the Directions board: names and concept, a
 *          phone mock of the same lesson moment, palette (semantic roles
 *          first), computed contrast, a type specimen per declared family,
 *          line/shape and motion notes, assets, deviance, and the two actions
 *          (set active, duplicate/edit) that each end in a reviewed draft PR.
 */

import { useMemo, type ReactNode } from 'react'
import { Badge, Btn, DataTableCell, DataTableHead } from '../ui'
import { RESOLVED_API_URL } from '../../lib/env'
import type { DesignDirection, DesignDirectionsResponse } from '../../lib/recipeTypes'
import { RecipeStateGlyph } from '../recipe/RecipeStateChip'
import { StatusPill } from '../signal/StatusMark'
import { formatRatio } from './designTokens'
import { directionAssetUrl, orderPalette, resolveDirectionRoles } from './directionMock'
import { DirectionPhoneMock } from './DirectionPhoneMock'

const MAX_SWATCHES = 24
const MAX_ASSETS = 6

/** What a card asks the board to open. */
export interface DirectionAction {
  kind: 'activate' | 'duplicate'
  direction: string
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="mt-5 border-t border-edge pt-2 text-sm font-semibold text-fg-secondary">
      {children}
    </h3>
  )
}

function Verdict({ pass }: { pass: boolean | null }) {
  if (pass === null) return <span data-verdict="unknown"><StatusPill status="idle" label="Not judged" /></span>
  return <span data-verdict={pass ? 'pass' : 'fail'}><StatusPill status={pass ? 'passed' : 'failed'} label={pass ? 'Pass' : 'Fail'} /></span>
}

function DevianceLine({ direction }: { direction: DesignDirection }) {
  if (!direction.active) {
    return <p className="text-sm text-fg-secondary">Not scanned — only the active direction is scanned.</p>
  }
  const d = direction.deviance
  if (!d) return <p className="text-sm text-fg-secondary">Not scanned yet. Press Check for drift in the Tokens view.</p>
  if (d.status === 'running') return <p className="text-sm text-fg-secondary">A scan is running.</p>
  if (d.score === null) {
    return (
      <p className="text-sm text-fg-secondary">
        <span className="font-semibold">Not scored</span> — the last scan ({d.status}) had nothing it could judge.
      </p>
    )
  }
  return (
    <p className="text-sm text-fg-secondary">
      Drift score <span className="text-sm font-semibold text-fg">{Math.round(d.score)}</span> / 100 (lower
      is better) · {d.status}
    </p>
  )
}

interface DirectionCardProps {
  direction: DesignDirection
  specimen: DesignDirectionsResponse['specimen']
  /** Changes can be proposed for this app; the board says why not. */
  canChange: boolean
  onStart: (action: DirectionAction) => void
}

export function DirectionCard({ direction, specimen, canChange, onStart }: DirectionCardProps) {
  const roles = useMemo(() => resolveDirectionRoles(direction.tokens), [direction.tokens])
  const palette = useMemo(() => orderPalette(direction), [direction])

  return (
    <section
      className="min-w-0 border-b border-edge py-6 last:border-b-0 min-[1100px]:border-b-0 min-[1100px]:border-r min-[1100px]:px-5 min-[1100px]:last:border-r-0"
      aria-labelledby={`direction-${direction.name}`}
      data-testid="direction-card"
      data-direction={direction.name}
    >
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`direction-${direction.name}`} className="text-lg font-semibold text-fg">
            {direction.displayName}
          </h2>
          {direction.nativeName && <span className="text-base text-fg-secondary">{direction.nativeName}</span>}
          {direction.active && (
            <Badge tone="ok" title="mushi.recipe.json points at this direction">
              <span data-testid="active-badge">Active</span>
            </Badge>
          )}
          {direction.readOnly && (
            <Badge
              tone="neutral"
              className="gap-1"
              title="A comparison set: never scanned and never edited in place. Set active or duplicate it to change it."
            >
              <RecipeStateGlyph glyph="ring" />
              <span data-testid="read-only-badge">Read-only — inactive</span>
            </Badge>
          )}
        </div>
        <p className="text-sm text-fg-secondary">
          directions/{direction.name} · {direction.tokenCount.toLocaleString()} tokens
          {direction.issues.length > 0 ? ` · ${direction.issues.length} token issues` : ''}
        </p>
        {direction.concept && <p className="text-sm text-fg-secondary">{direction.concept}</p>}
        {direction.note && (
          <p className="text-sm text-fg-secondary" data-testid="direction-note">
            <span className="font-medium text-fg">Note:</span> {direction.note}
          </p>
        )}
        {canChange && (
          <div className="flex flex-wrap gap-2 pt-1">
            {!direction.active && (
              // Tinted: each direction column has one, and the board is one area (ADR 0130 section 7).
              <Btn kind="save" size="sm" variant="ghost" title="Preview pointing mushi.recipe.json at this direction" onClick={() => onStart({ kind: 'activate', direction: direction.name })}>
                Set active direction
              </Btn>
            )}
            <Btn kind="save" glyph="edit" size="sm" variant="ghost" title="Copy this direction into a new folder" onClick={() => onStart({ kind: 'duplicate', direction: direction.name })}>
              Duplicate / edit direction
            </Btn>
          </div>
        )}
      </header>

      <DirectionPhoneMock label={direction.displayName} roles={roles} word={specimen.word} sample={specimen.sample} />
      {roles.defaulted.length > 0 && (
        <p className="text-center text-sm text-fg-secondary">
          No token for: {roles.defaulted.join(', ')} — shown with neutral defaults.
        </p>
      )}

      <Heading>Palette</Heading>
      {palette.length === 0 ? (
        <p className="text-sm text-fg-secondary">No colour tokens.</p>
      ) : (
        <ul
          // mushi-mushi-allowlist: each colour keeps 8rem and the row fits as many as the width allows; no grid token does auto-fill
          className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2">
          {palette.slice(0, MAX_SWATCHES).map((t) => (
            <li key={t.path} className="flex min-w-0 items-center gap-2">
              <span
                className="h-7 w-7 shrink-0 border border-edge"
                style={{ background: t.hex ?? 'transparent' }}
                role="img"
                aria-label={`Swatch ${t.hex}`}
              />
              <span className="flex min-w-0 flex-col text-sm">
                <span className="text-fg wrap-anywhere">
                  {t.path.replace(/^color\./, '')}
                </span>
                <span className="text-fg-secondary">{t.hex}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {palette.length > MAX_SWATCHES && (
        <p className="mt-1 text-sm text-fg-secondary">+{palette.length - MAX_SWATCHES} more colour tokens</p>
      )}

      <Heading>Contrast (computed)</Heading>
      {direction.contrast.length === 0 ? (
        <p className="text-sm text-fg-secondary">No contrast pairs declared in mushi.recipe.json.</p>
      ) : (
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr>
              <DataTableHead className="w-18">Sample</DataTableHead>
              <DataTableHead>Use</DataTableHead>
              <DataTableHead align="right" className="w-24">
                Ratio
              </DataTableHead>
            </tr>
          </thead>
          <tbody>
            {direction.contrast.map((p, i) => (
              <tr key={`${p.fg}|${p.bg}|${i}`} className="border-t border-edge-subtle align-middle">
                <DataTableCell>
                  {p.fgHex && p.bgHex ? (
                    <span
                      className="inline-block whitespace-nowrap border border-edge-subtle px-1.5 py-0.5 font-bold"
                      style={{ color: p.fgHex, background: p.bgHex, fontFamily: roles.fontBody }}
                      role="img"
                      aria-label={`${p.fg} on ${p.bg}`}
                    >
                      Aa ก
                    </span>
                  ) : (
                    <span className="text-sm text-fg-secondary">n/a</span>
                  )}
                </DataTableCell>
                <DataTableCell>
                  <span className="block wrap-break-word text-fg">{p.use ?? `${p.fg} on ${p.bg}`}</span>
                  <span className="block text-fg-secondary">Needs {p.min}:1</span>
                  {p.pass === null && p.problem && <span className="block text-sm text-fg-secondary">{p.problem}</span>}
                </DataTableCell>
                <DataTableCell align="right">
                  <span className="block tabular-nums" data-testid="direction-contrast-ratio">
                    {formatRatio(p.ratio)}
                  </span>
                  <Verdict pass={p.pass} />
                </DataTableCell>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <Heading>Type</Heading>
      {direction.fonts.length === 0 ? (
        <p className="text-sm text-fg-secondary">No font families declared.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {direction.fonts.map((f) => {
            const family = f.families.length > 0 ? f.families.map((n) => (n.includes(' ') ? `"${n}"` : n)).join(', ') : 'inherit'
            return (
              <li key={f.path} className="overflow-hidden border border-edge-subtle p-2.5">
                <p className="text-sm text-fg-secondary">
                  {f.role} · {f.families.join(', ') || 'no families'}
                </p>
                <p className="text-2xl leading-snug wrap-anywhere text-fg" style={{ fontFamily: family }}>
                  {specimen.sample}
                </p>
                <p className="text-base wrap-anywhere text-fg-secondary" style={{ fontFamily: family }}>
                  {specimen.latin}
                </p>
              </li>
            )
          })}
        </ul>
      )}

      <Heading>Line and shape</Heading>
      <NoteList items={direction.line} empty="No line or shape tokens." />

      <Heading>Motion</Heading>
      <NoteList items={direction.motion} empty="No motion tokens." />

      <Heading>Assets</Heading>
      {direction.assets.length === 0 ? (
        <p className="text-sm text-fg-secondary">No assets declared.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2">
          {direction.assets.slice(0, MAX_ASSETS).map((a) => {
            const src = directionAssetUrl(a.url, RESOLVED_API_URL)
            return (
              <li key={a.path} className="flex min-w-0 flex-col gap-1" data-testid="direction-asset">
                {src ? (
                  <img
                    src={src}
                    alt={`${a.kind}: ${a.path}`}
                    loading="lazy"
                    className="max-h-40 w-full border border-edge-subtle object-contain"
                  />
                ) : (
                  <span className="flex h-20 items-center justify-center border border-dashed border-edge text-sm text-fg-secondary">
                    preview unavailable
                  </span>
                )}
                <span className="truncate text-sm text-fg-secondary" title={a.path}>
                  {a.path}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {direction.assets.length > MAX_ASSETS && (
        <p className="mt-1 text-sm text-fg-secondary">+{direction.assets.length - MAX_ASSETS} more assets</p>
      )}

      <Heading>Drift</Heading>
      <DevianceLine direction={direction} />
    </section>
  )
}

function NoteList({ items, empty }: { items: Array<{ path: string; display: string }>; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-fg-secondary">{empty}</p>
  return (
    <dl className="flex flex-col gap-0.5 text-sm">
      {items.map((m) => (
        <div key={m.path} className="flex min-w-0 items-baseline justify-between gap-3">
          <dt className="min-w-0 truncate text-sm text-fg-secondary">{m.path}</dt>
          <dd className="shrink-0 text-sm text-fg">{m.display}</dd>
        </div>
      ))}
    </dl>
  )
}
