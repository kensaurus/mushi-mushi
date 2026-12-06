/**
 * Visual + copy metadata for kenji skills (kensaurus/skills) categories.
 * Used by SkillPipelinesPage catalog headers and skill cards.
 *
 * Badge/accent classes use admin @theme semantic tokens only (no raw Tailwind
 * palette) so category chips stay WCAG-safe and theme-consistent.
 */
import type { ComponentType } from 'react'

type CategoryIconProps = { size?: number; className?: string }
import {
  IconAudit,
  IconBolt,
  IconExport,
  IconGraph,
  IconMenu,
  IconNetwork,
  IconNote,
  IconPencil,
  IconPlay,
  IconShield,
  IconSkills,
  IconSliders,
  IconStorage,
  IconTerminal,
} from '../icons'
import { CHIP_TONE } from '../../lib/chipTone'

export interface SkillCategoryMeta {
  label: string
  hint: string
  Icon: ComponentType<CategoryIconProps>
  /** Icon badge: background + foreground */
  badgeClass: string
  /** Optional left accent on category section */
  accentClass: string
}

const SKILL_CATEGORY_META: Record<string, SkillCategoryMeta> = {
  workflow: {
    label: 'Workflows',
    hint: 'Multi-step bundles that chain skills end-to-end',
    Icon: IconGraph,
    badgeClass: `${CHIP_TONE.accent}`,
    accentClass: 'border-l-accent/50',
  },
  debug: {
    label: 'Debug',
    hint: 'Reproduce, isolate, and fix errors with production context',
    Icon: IconTerminal,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  test: {
    label: 'Test',
    hint: 'Playwright sweeps, QA coverage, and adversarial red-team',
    Icon: IconPlay,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  audit: {
    label: 'Audit',
    hint: 'Security, accessibility, performance, and design-system checks',
    Icon: IconAudit,
    badgeClass: `${CHIP_TONE.info}`,
    accentClass: 'border-l-info/50',
  },
  enhance: {
    label: 'Enhance',
    hint: 'Polish UI, UX, SEO, PWA, and post-launch iteration',
    Icon: IconSliders,
    badgeClass: `${CHIP_TONE.medium}`,
    accentClass: 'border-l-rose/50',
  },
  iterate: {
    label: 'Iterate',
    hint: 'Ranked fix loops on a live app and agent-harness guards',
    Icon: IconBolt,
    badgeClass: `${CHIP_TONE.info}`,
    accentClass: 'border-l-info/50',
  },
  backend: {
    label: 'Backend',
    hint: 'API design, observability, error handling, and data pipelines',
    Icon: IconNetwork,
    badgeClass: `${CHIP_TONE.info}`,
    accentClass: 'border-l-info/50',
  },
  design: {
    label: 'Design',
    hint: 'PRDs, themes, motion, and generative visual assets',
    Icon: IconPencil,
    badgeClass: `${CHIP_TONE.accent}`,
    accentClass: 'border-l-accent/50',
  },
  deploy: {
    label: 'Deploy',
    hint: 'Ship verification, npm releases, and launch readiness',
    Icon: IconExport,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  data: {
    label: 'Data',
    hint: 'ETL, visualization, and pipeline idempotency',
    Icon: IconStorage,
    badgeClass: 'bg-surface-overlay text-fg-muted',
    accentClass: 'border-l-edge-subtle',
  },
  mobile: {
    label: 'Mobile',
    hint: 'React Native, Capacitor, and emulator workflows',
    Icon: IconBolt,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  docs: {
    label: 'Docs',
    hint: 'READMEs, API docs, and co-authored documentation',
    Icon: IconNote,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  mushi: {
    label: 'Mushi Mushi',
    hint: 'Health checks, setup, and integration smoke tests',
    Icon: IconSkills,
    badgeClass: `${CHIP_TONE.brand}`,
    accentClass: 'border-l-brand/50',
  },
  meta: {
    label: 'Meta',
    hint: 'Skill authoring, MCP builders, and agent tooling',
    Icon: IconSliders,
    badgeClass: `${CHIP_TONE.accent}`,
    accentClass: 'border-l-accent/50',
  },
  protocol: {
    label: 'Protocol',
    hint: 'Browser anti-stall and automation guardrails',
    Icon: IconShield,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  // The families below come from the pack's own index (skill-sync reads
  // docs/SKILLS.md); before that they were all "Other" or a bare prefix.
  plan: {
    label: 'Plan',
    hint: 'Audit first, change only after you approve the plan',
    Icon: IconNote,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  housekeep: {
    label: 'Housekeeping',
    hint: 'Consolidate or clear one drifted register',
    Icon: IconStorage,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  thirdparty: {
    label: 'Third-party',
    hint: 'Skills maintained upstream and vendored into the pack',
    Icon: IconExport,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  core: {
    label: 'Core',
    hint: 'Close everything, burndown, research, handoff',
    Icon: IconBolt,
    badgeClass: `${CHIP_TONE.brand}`,
    accentClass: 'border-l-brand/50',
  },
  cursor: {
    label: 'Cursor IDE',
    hint: 'Canvas, hooks, rules, PR splitter and CLI helpers for Cursor',
    Icon: IconTerminal,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
    accentClass: 'border-l-edge-subtle',
  },
  other: {
    label: 'Other',
    hint: 'Uncategorized skills from synced sources',
    Icon: IconMenu,
    badgeClass: 'bg-surface-overlay text-fg-muted',
    accentClass: 'border-l-edge-subtle',
  },
}

export function getSkillCategoryMeta(category: string): SkillCategoryMeta {
  return SKILL_CATEGORY_META[category] ?? {
    label: category.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    hint: 'Skills from synced sources',
    Icon: IconMenu,
    badgeClass: 'bg-surface-overlay text-fg-muted',
    accentClass: 'border-l-edge-subtle',
  }
}
