/**
 * Plain-language Skill Pipelines modes: handoff vs cloud (the /skills help panel's modes list).
 */

export interface SkillModeDefinition {
  id: 'handoff' | 'cloud'
  label: string
  plain: string
  bestFor: string
  requires: string
}

export const SKILL_MODE_DEFINITIONS: SkillModeDefinition[] = [
  {
    id: 'handoff',
    label: 'Handoff mode',
    plain: 'Mushi Mushi composes a run packet — skill instructions + report context — for your local Cursor agent.',
    bestFor: 'When you want to review each step yourself in the IDE.',
    requires: 'mcp:read or mcp:write key; no Cursor Cloud API key needed.',
  },
  {
    id: 'cloud',
    label: 'Cloud mode',
    plain: 'Each pipeline step starts a Cursor Cloud agent run on its own.',
    bestFor: 'Hands-off workflows like audit-uiux-design-system on a report.',
    requires: 'Cursor API key in Settings + GitHub repo connected.',
  },
]
