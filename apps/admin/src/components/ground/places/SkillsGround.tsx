/**
 * FILE: apps/admin/src/components/ground/places/SkillsGround.tsx
 * PURPOSE: The picture over Agent skills › Sources: a garden with one plant per skill, a bed per kind, the largest
 *          first and as wide as it is large. What the last sync added or changed is in flower.
 */

import type { AgentSkill } from '../../skills/skillPipelineTypes'
import { Plant } from '../placeMarks'
import type { GroundScene } from '../GroundBand'
import { PlaceGround } from '../PlaceGround'

/** The server stamps a skill only when a sync changed it, and the source when the sync ends. */
const ONE_SYNC = 15 * 60_000
const ROW = 21
const STEP = 17
const NARROW = 76

/** @internal Exported for tests. The beds that fit in `width`; the smallest share the last one. */
export function skillBeds<T extends { category: string }>(skills: readonly T[], width: number): Array<{ kind: string; skills: T[] }> {
  const by = new Map<string, T[]>()
  for (const s of skills) by.set(s.category, [...(by.get(s.category) ?? []), s])
  const beds = [...by].map(([kind, list]) => ({ kind, skills: list })).sort((a, b) => b.skills.length - a.skills.length)
  const fit = Math.max(2, Math.floor(width / 84))
  if (beds.length <= fit) return beds
  return [...beds.slice(0, fit - 1), { kind: 'other', skills: beds.slice(fit - 1).flatMap((b) => b.skills) }]
}

/** @internal Exported for tests. Skills the last sync changed. */
export function changedAtSync<T extends { updated_at: string }>(skills: readonly T[], syncedAt: string | null): T[] {
  if (!syncedAt) return []
  const at = Date.parse(syncedAt)
  return skills.filter((s) => Math.abs(at - Date.parse(s.updated_at)) < ONE_SYNC)
}

export function SkillsGround({ skills, total, syncedAt }: { skills: readonly AgentSkill[]; /** In the whole catalog; the page reads the first 200. */ total: number; syncedAt: string | null }) {
  const changed = new Set(changedAtSync(skills, syncedAt).map((s) => s.id))
  const all = Math.max(total, skills.length)
  const lay = (w: number) => {
    const side = w < 640 ? 16 : 24
    const beds = skillBeds(skills, w - 2 * side)
    const spare = Math.max(0, w - 2 * side - beds.length * NARROW)
    let x = side
    return beds.map((b) => {
      const wide = NARROW + (spare * b.skills.length) / skills.length
      const bed = { ...b, x, w: wide - 12, whole: wide }
      x += wide
      return bed
    })
  }
  return (
    <PlaceGround
      id="skills"
      label="Every skill, by kind"
      ready
      testId="skills-ground"
      title={`${all.toLocaleString('en-US')} ${all === 1 ? 'skill' : 'skills'} your agent can use`}
      facts={all > skills.length ? `Drawn: the first ${skills.length}.` : changed.size > 0 ? changed.size === 1 ? 'The one in flower changed at the last sync.' : `The ${changed.size} in flower changed at the last sync.` : null}
      scene={({ w, h, ground }) => {
        const beds = lay(w)
        const most = Math.max(...beds.map((b) => Math.ceil(b.skills.length / Math.max(1, Math.floor(b.w / STEP)))))
        const up = Math.min(h - 104, 26 + most * ROW)
        const points: GroundScene['points'] = [[0, h - up - 3], [w * 0.4, h - up], [w * 0.8, h - up - 5], [w, h - up - 2]]
        const y = ground(points)
        let i = 0
        return {
          points,
          marks: beds.map((b) => {
            const cols = Math.max(1, Math.floor(b.w / STEP))
            return [...b.skills].sort((p, q) => Number(changed.has(q.id)) - Number(changed.has(p.id))).map((s, n) => {
              const x = b.x + 8 + (n % cols) * STEP
              return <g key={s.id}><title>{s.title}</title><Plant x={x} y={y(x) + 2 + Math.floor(n / cols) * ROW} fresh={changed.has(s.id)} i={i++ % 24} /></g>
            })
          }),
        }
      }}
      numbers={(w) => (
        <ul className="ground-numbers" style={{ gridTemplateColumns: lay(w).map((b) => `${b.whole}px`).join(' ') }}>
          {lay(w).map((b) => (
            <li key={b.kind} className="min-w-0">
              <span className="ground-count"><span className="ground-n tabular-nums">{b.skills.length}</span></span>
              <span className="ground-under block truncate first-letter:uppercase">{b.kind}</span>
            </li>
          ))}
        </ul>
      )}
    />
  )
}
