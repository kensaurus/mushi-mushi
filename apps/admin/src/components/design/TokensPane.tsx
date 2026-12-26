/**
 * FILE: apps/admin/src/components/design/TokensPane.tsx
 * PURPOSE: One kind of token in hand (Design system), drawn as what it is: colours as swatches, type as a
 *          line of text, spacing as bars, radius as corners. A name filter looks through every kind and
 *          names the others with a match. Edit opens a dialog; it only queues the new value.
 */

import { useState, type ReactNode } from 'react'
import { pluralizeWithCount } from '../../lib/format'
import type { DesignEditability, DesignToken, TokenEdit } from '../../lib/recipeTypes'
import { Btn, Input } from '../ui'
import {
  clampPx,
  cubicBezierString,
  editKey,
  formatEditValue,
  sectionTokens,
  swatchColor,
  TOKEN_SECTION_LABEL,
  tokenEditBlocker,
  tokenPx,
  typographyParts,
  type TokenSection,
} from './designTokens'
import { TokenEditDialog } from './TokenEditDialog'

const LATIN_SAMPLE = 'The quick brown fox jumps over the lazy dog 0123456789'
const THAI_SAMPLE = 'ภาษาไทยสวัสดีครับ เรียนภาษา'
const MAX_TYPE_PX = 64
const MAX_BAR_PX = 320
const MAX_RADIUS_BOX_PX = 64
/** Tokens shown before "View all". */
const PREVIEW_COUNT = 24

interface TokensPaneProps {
  section: TokenSection
  tokens: readonly DesignToken[]
  editable: DesignEditability
  set: string | null
  queued: ReadonlyMap<string, TokenEdit>
  onQueue: (edit: TokenEdit) => void
  locked: boolean
  /** Kept by the page, so it holds while the person looks at another kind. */
  filter: string
  onFilter: (text: string) => void
  onSection: (section: TokenSection) => void
}

/** Tokens whose path or code names contain the filter text (case-insensitive). */
function matches(t: DesignToken, needle: string): boolean {
  return needle === '' || [t.path, t.cssVar, t.ts, t.rn].some((n) => n?.toLowerCase().includes(needle))
}

export function TokensPane({ section, tokens, editable, set, queued, onQueue, locked, filter, onFilter, onSection }: TokensPaneProps) {
  const [all, setAll] = useState(false)
  const [editing, setEditing] = useState<DesignToken | null>(null)
  const needle = filter.trim().toLowerCase()
  const found = sectionTokens(tokens.filter((t) => matches(t, needle)))
  const groups = found.find((s) => s.section === section)?.groups ?? []
  const elsewhere = needle === '' ? [] : found.filter((s) => s.section !== section).map((s) => ({ section: s.section, count: s.groups.reduce((n, g) => n + g.tokens.length, 0) }))
  const count = groups.reduce((n, g) => n + g.tokens.length, 0)
  // A filter shows every match; otherwise the first PREVIEW_COUNT until "View all".
  let budget = all || needle !== '' ? Infinity : PREVIEW_COUNT
  const shown = groups
    .map((g) => {
      const take = g.tokens.slice(0, Math.max(0, budget))
      budget -= take.length
      return { group: g.group, tokens: take }
    })
    .filter((g) => g.tokens.length > 0)

  // Why some of them cannot be edited, said once and not under each one.
  const reasons = new Map<string, number>()
  if (editable.enabled) {
    for (const t of groups.flatMap((g) => g.tokens)) {
      const why = tokenEditBlocker(t, editable)
      if (why) reasons.set(why, (reasons.get(why) ?? 0) + 1)
    }
  }

  const thai = tokens.some((t) => t.type === 'fontFamily' && /thai/i.test(t.display))
  const edit = (t: DesignToken): ReactNode => {
    if (!editable.enabled) return null
    if (tokenEditBlocker(t, editable)) return <span className="shrink-0 text-sm text-fg-secondary">Read-only</span>
    return (
      <Btn kind="quiet" size="sm" variant="ghost" className="shrink-0" disabled={locked} title={locked ? 'Finish or discard the current change first' : `Edit ${t.path}`} aria-label={`Edit ${t.path}`} onClick={() => setEditing(t)}>
        Edit
      </Btn>
    )
  }
  const names = (t: DesignToken, value: ReactNode) => {
    const code = [t.cssVar, t.ts, t.rn].filter(Boolean).join(' · ')
    const change = queued.get(editKey({ path: t.path, set: set ?? undefined }))
    return (
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
        <span className="font-medium text-fg wrap-anywhere">{t.path}</span>
        <span className="text-fg-secondary wrap-anywhere">{value}</span>
        {code ? <span className="text-fg-secondary wrap-anywhere">{code}</span> : null}
        {t.aliasOf ? <span className="text-fg-secondary wrap-anywhere">Alias of {t.aliasOf}</span> : null}
        {change ? <span className="text-fg wrap-anywhere">Queued: {formatEditValue(change.value)}</span> : null}
      </span>
    )
  }
  const two = section === 'color' || section === 'radius'

  return (
    <article className="@container flex min-w-0 flex-col gap-4" data-testid="design-tokens" data-section={section}>
      <header className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-xl leading-7 font-semibold tracking-tight text-fg">{TOKEN_SECTION_LABEL[section]}</h3>
        {section === 'type' ? <p className="max-w-reading text-sm text-fg-secondary">Drawn in your font where it is installed on this device, otherwise in your system&apos;s font.</p> : null}
        {editable.enabled ? null : (
          <p className="max-w-reading text-sm text-fg-secondary">Changing tokens from here is off. {editable.reason ?? 'Mushi Mushi can show your tokens but not open a pull request that edits them.'}</p>
        )}
        {[...reasons].map(([why, n]) => <p key={why} className="max-w-reading text-sm text-fg-secondary">{n} read-only: {why}</p>)}
      </header>
      {/* A small set needs no filter, but one typed for another set must stay in sight. */}
      {tokens.length > PREVIEW_COUNT || filter !== '' ? (
        <div className="flex flex-col gap-2">
          <Input label="Filter by name" type="search" value={filter} onChange={(e) => onFilter(e.target.value)} placeholder="color.action, --space-md, radius" className="max-w-sm" />
          {elsewhere.length > 0 ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
              Also in
              {elsewhere.map((s) => (
                <Btn key={s.section} kind="open" glyph="none" size="sm" variant="ghost" onClick={() => onSection(s.section)}>
                  {TOKEN_SECTION_LABEL[s.section]} ({s.count})
                </Btn>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
      {count === 0 ? <p className="text-sm text-fg-secondary">{needle ? `No ${TOKEN_SECTION_LABEL[section].toLowerCase()} token has this name.` : 'This set has none.'}</p> : null}
      {shown.map((g) => (
        <section key={g.group} aria-label={g.group} className="flex min-w-0 flex-col gap-1">
          {groups.length > 1 ? <h4 className="text-sm font-semibold text-fg">{g.group}</h4> : null}
          <ul className={`grid grid-cols-1 gap-x-6 ${two ? '@lg:grid-cols-2' : ''}`}>
            {g.tokens.map((t) => (
              <li key={t.path} className="flex min-w-0 flex-col gap-2 border-t border-rule-subtle py-3">
                <span className="flex min-w-0 items-start gap-3">
                  <Picture section={section} token={t} />
                  {names(t, valueOf(section, t))}
                  {edit(t)}
                </span>
                {section === 'type' ? <TypeSample token={t} thai={thai} /> : null}
                {section === 'spacing' ? <Bar token={t} /> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {count > PREVIEW_COUNT && needle === '' && !all ? (
        <Btn kind="open" glyph="down" size="sm" variant="ghost" className="self-start" onClick={() => setAll(true)}>
          View all {pluralizeWithCount(count, 'token')}
        </Btn>
      ) : null}
      {editing ? (
        <TokenEditDialog
          token={editing}
          set={set}
          queued={queued.get(editKey({ path: editing.path, set: set ?? undefined }))}
          locked={locked}
          onQueue={(e) => {
            onQueue(e)
            setEditing(null)
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </article>
  )
}

function valueOf(section: TokenSection, t: DesignToken): string {
  if (section === 'color') return t.hex ?? t.display
  if (section === 'other') return `${t.type ?? 'untyped'}, ${t.display}`
  if (t.type === 'cubicBezier') return cubicBezierString(t)
  if (section === 'type' && clampPx(typographyParts(t).sizePx, MAX_TYPE_PX).clamped) return `${t.display}, drawn at ${MAX_TYPE_PX}px`
  return t.display
}

function Picture({ section, token }: { section: TokenSection; token: DesignToken }) {
  if (section === 'color') {
    const swatch = swatchColor(token)
    return swatch ? <span className="size-12 shrink-0 rounded-sm border border-edge" style={{ background: swatch }} role="img" aria-label={`Swatch ${swatch}`} /> : null
  }
  if (section === 'radius') {
    return <span aria-hidden="true" className="block size-16 shrink-0 border-2 border-brand/60 bg-brand/10" style={{ borderRadius: clampPx(tokenPx(token), MAX_RADIUS_BOX_PX).px ?? 0 }} />
  }
  return null
}

function TypeSample({ token, thai }: { token: DesignToken; thai: boolean }) {
  const parts = typographyParts(token)
  const style = { fontFamily: parts.family, fontSize: clampPx(parts.sizePx, MAX_TYPE_PX).px ?? undefined, fontWeight: parts.weight ?? undefined, lineHeight: parts.lineHeight ?? undefined }
  return (
    <>
      <p className="truncate text-fg" style={style}>{LATIN_SAMPLE}</p>
      {/* Only for an app that sets a Thai font: elsewhere it reads as a mistake. */}
      {thai ? <p lang="th" className="truncate text-fg" style={style}>{THAI_SAMPLE}</p> : null}
    </>
  )
}

function Bar({ token }: { token: DesignToken }) {
  const w = clampPx(tokenPx(token), MAX_BAR_PX)
  if (w.px === null) return null
  return <span aria-hidden="true" className="block h-3 max-w-full rounded-sm bg-brand/60" style={{ width: Math.max(w.px, 1) }} />
}
