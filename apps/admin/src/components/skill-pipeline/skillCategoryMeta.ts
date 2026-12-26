/**
 * Visual + copy metadata for kenji skills (kensaurus/skills) categories.
 * Used by the catalog headers and the open skill on Agent skills.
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

export interface SkillCategoryMeta {
  label: string
  hint: string
  Icon: ComponentType<CategoryIconProps>
}

const SKILL_CATEGORY_META: Record<string, SkillCategoryMeta> = {
  workflow: {
    label: 'Workflows',
    hint: 'Multi-step bundles that chain skills end-to-end',
    Icon: IconGraph,
  },
  debug: {
    label: 'Debug',
    hint: 'Reproduce, isolate, and fix errors with production context',
    Icon: IconTerminal,
  },
  test: {
    label: 'Test',
    hint: 'Playwright sweeps, QA coverage, and adversarial red-team',
    Icon: IconPlay,
  },
  audit: {
    label: 'Audit',
    hint: 'Security, accessibility, performance, and design-system checks',
    Icon: IconAudit,
  },
  enhance: {
    label: 'Enhance',
    hint: 'Polish UI, UX, SEO, PWA, and post-launch iteration',
    Icon: IconSliders,
  },
  iterate: {
    label: 'Iterate',
    hint: 'Ranked fix loops on a live app and agent-harness guards',
    Icon: IconBolt,
  },
  backend: {
    label: 'Backend',
    hint: 'API design, observability, error handling, and data pipelines',
    Icon: IconNetwork,
  },
  design: {
    label: 'Design',
    hint: 'PRDs, themes, motion, and generative visual assets',
    Icon: IconPencil,
  },
  deploy: {
    label: 'Deploy',
    hint: 'Ship verification, npm releases, and launch readiness',
    Icon: IconExport,
  },
  data: {
    label: 'Data',
    hint: 'ETL, visualization, and pipeline idempotency',
    Icon: IconStorage,
  },
  mobile: {
    label: 'Mobile',
    hint: 'React Native, Capacitor, and emulator workflows',
    Icon: IconBolt,
  },
  docs: {
    label: 'Docs',
    hint: 'READMEs, API docs, and co-authored documentation',
    Icon: IconNote,
  },
  mushi: {
    label: 'Mushi Mushi',
    hint: 'Health checks, setup, and integration smoke tests',
    Icon: IconSkills,
  },
  meta: {
    label: 'Meta',
    hint: 'Skill authoring, MCP builders, and agent tooling',
    Icon: IconSliders,
  },
  protocol: {
    label: 'Protocol',
    hint: 'Browser anti-stall and automation guardrails',
    Icon: IconShield,
  },
  // The families below come from the pack's own index (skill-sync reads
  // docs/SKILLS.md); before that they were all "Other" or a bare prefix.
  plan: {
    label: 'Plan',
    hint: 'Audit first, change only after you approve the plan',
    Icon: IconNote,
  },
  housekeep: {
    label: 'Housekeeping',
    hint: 'Consolidate or clear one drifted register',
    Icon: IconStorage,
  },
  thirdparty: {
    label: 'Third-party',
    hint: 'Skills maintained upstream and vendored into the pack',
    Icon: IconExport,
  },
  core: {
    label: 'Core',
    hint: 'Close everything, burndown, research, handoff',
    Icon: IconBolt,
  },
  cursor: {
    label: 'Cursor IDE',
    hint: 'Canvas, hooks, rules, PR splitter and CLI helpers for Cursor',
    Icon: IconTerminal,
  },
  other: {
    label: 'Other',
    hint: 'Uncategorized skills from synced sources',
    Icon: IconMenu,
  },
}

export function getSkillCategoryMeta(category: string): SkillCategoryMeta {
  return SKILL_CATEGORY_META[category] ?? {
    label: category.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    hint: 'Skills from synced sources',
    Icon: IconMenu,
  }
}
