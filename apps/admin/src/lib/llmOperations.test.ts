import { describe, expect, it } from 'vitest'
import { taskName } from './llmOperations'

describe('taskName: one name for an AI task on every page', () => {
  it('says the same by function (Health) and by function and stage (AI spend)', () => {
    for (const [fn, key] of [['webhooks-github-indexer', 'webhooks-github-indexer:embedding'], ['rag', 'rag:embedding'], ['fix-worker', 'fix-worker:fix'], ['judge-batch', 'judge-batch:judge'], ['classify-report', 'classify-report:stage2']] as const) {
      expect(taskName(key)).toBe(taskName(fn))
    }
    expect(taskName('webhooks-github-indexer')).toBe('Code index')
  })

  it('keeps apart what one function does in more than one step', () => {
    expect(taskName('classify-report:vision')).toBe('Screenshot read')
    expect(taskName('classify-report:embedding')).toBe('Classify report (search index)')
    expect(taskName('api:ux-scorecard')).toBe('Screen scores')
  })

  it('writes a task it does not know as words, never as code', () => {
    expect(taskName('fix-dry-run')).toBe('Fix dry run')
  })
})
