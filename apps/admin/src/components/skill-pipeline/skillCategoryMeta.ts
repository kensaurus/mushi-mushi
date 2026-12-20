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
}

const SKILL_CATEGORY_META: Record<string, SkillCategoryMeta> = {
  workflow: {
    label: 'Workflows',
    hint: 'Multi-step bundles that chain skills end-to-end',
    Icon: IconGraph,
    badgeClass: `${CHIP_TONE.accent}`,
  },
  debug: {
    label: 'Debug',
    hint: 'Reproduce, isolate, and fix errors with production context',
    Icon: IconTerminal,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  test: {
    label: 'Test',
    hint: 'Playwright sweeps, QA coverage, and adversarial red-team',
    Icon: IconPlay,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  audit: {
    label: 'Audit',
    hint: 'Security, accessibility, performance, and design-system checks',
    Icon: IconAudit,
    badgeClass: `${CHIP_TONE.info}`,
  },
  enhance: {
    label: 'Enhance',
    hint: 'Polish UI, UX, SEO, PWA, and post-launch iteration',
    Icon: IconSliders,
    badgeClass: `${CHIP_TONE.medium}`,
  },
  iterate: {
    label: 'Iterate',
    hint: 'Ranked fix loops on a live app and agent-harness guards',
    Icon: IconBolt,
    badgeClass: `${CHIP_TONE.info}`,
  },
  backend: {
    label: 'Backend',
    hint: 'API design, observability, error handling, and data pipelines',
    Icon: IconNetwork,
    badgeClass: `${CHIP_TONE.info}`,
  },
  design: {
    label: 'Design',
    hint: 'PRDs, themes, motion, and generative visual assets',
    Icon: IconPencil,
    badgeClass: `${CHIP_TONE.accent}`,
  },
  deploy: {
    label: 'Deploy',
    hint: 'Ship verification, npm releases, and launch readiness',
    Icon: IconExport,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  data: {
    label: 'Data',
    hint: 'ETL, visualization, and pipeline idempotency',
    Icon: IconStorage,
    badgeClass: 'bg-surface-overlay text-fg-muted',
  },
  mobile: {
    label: 'Mobile',
    hint: 'React Native, Capacitor, and emulator workflows',
    Icon: IconBolt,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  docs: {
    label: 'Docs',
    hint: 'READMEs, API docs, and co-authored documentation',
    Icon: IconNote,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  mushi: {
    label: 'Mushi Mushi',
    hint: 'Health checks, setup, and integration smoke tests',
    Icon: IconSkills,
    badgeClass: `${CHIP_TONE.brand}`,
  },
  meta: {
    label: 'Meta',
    hint: 'Skill authoring, MCP builders, and agent tooling',
    Icon: IconSliders,
    badgeClass: `${CHIP_TONE.accent}`,
  },
  protocol: {
    label: 'Protocol',
    hint: 'Browser anti-stall and automation guardrails',
    Icon: IconShield,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  // The families below come from the pack's own index (skill-sync reads
  // docs/SKILLS.md); before that they were all "Other" or a bare prefix.
  plan: {
    label: 'Plan',
    hint: 'Audit first, change only after you approve the plan',
    Icon: IconNote,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  housekeep: {
    label: 'Housekeeping',
    hint: 'Consolidate or clear one drifted register',
    Icon: IconStorage,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  thirdparty: {
    label: 'Third-party',
    hint: 'Skills maintained upstream and vendored into the pack',
    Icon: IconExport,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  core: {
    label: 'Core',
    hint: 'Close everything, burndown, research, handoff',
    Icon: IconBolt,
    badgeClass: `${CHIP_TONE.brand}`,
  },
  cursor: {
    label: 'Cursor IDE',
    hint: 'Canvas, hooks, rules, PR splitter and CLI helpers for Cursor',
    Icon: IconTerminal,
    badgeClass: 'bg-surface-overlay text-fg-secondary',
  },
  other: {
    label: 'Other',
    hint: 'Uncategorized skills from synced sources',
    Icon: IconMenu,
    badgeClass: 'bg-surface-overlay text-fg-muted',
  },
}

export function getSkillCategoryMeta(category: string): SkillCategoryMeta {
  return SKILL_CATEGORY_META[category] ?? {
    label: category.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    hint: 'Skills from synced sources',
    Icon: IconMenu,
    badgeClass: 'bg-surface-overlay text-fg-muted',
  }
}
