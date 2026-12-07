import { describe, expect, it } from 'vitest'
import { TDD_TOOL_CATALOG } from '../catalog'

// get_qa_story_run returns the run row from the recent-runs list. It has never returned evidence,
// and QA runs do not store screenshots, so its description must not promise them.
describe('get_qa_story_run', () => {
  const tool = TDD_TOOL_CATALOG.find((t) => t.name === 'get_qa_story_run')!

  it('does not promise screenshot URLs, and says runs keep none', () => {
    expect(tool.description).not.toMatch(/screenshot URLs?/i)
    expect(tool.description).not.toContain('qa_story_evidence')
    expect(tool.description).toContain('QA runs do not keep screenshots')
    expect(tool.useCase).not.toMatch(/screenshot/i)
  })
})
