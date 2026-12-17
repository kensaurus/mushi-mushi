/**
 * A PR `mushi work` opens is marked AI-generated (EU AI Act Art. 50): the
 * label through `gh api`, the first line of its body, and the commit
 * trailer (ai-disclosure.ts, a byte copy of the server's helper).
 */
import { describe, expect, it } from 'vitest'
import { AI_GENERATED_LINE, aiGeneratedTrailer, withAiGeneratedLine } from './ai-disclosure.js'
import { labelAiGenerated } from './work.js'
import { emptyDir } from '../worker/sandbox.js'

describe('labelAiGenerated', () => {
  it('adds the ai-generated label to the PR it opened', async () => {
    const calls: Array<{ cmd: string; args: readonly string[]; cwd?: string }> = []
    const ok = await labelAiGenerated('https://github.com/acme/shop/pull/42', () => undefined, async (cmd, args, opts) => {
      calls.push({ cmd, args, cwd: opts.cwd })
      return { code: 0, stdout: '[]', stderr: '' }
    })
    expect(ok).toBe(true)
    // From Mushi's own empty folder: gh never starts in the worktree an agent touched.
    expect(calls).toEqual([{ cmd: 'gh', args: ['api', '--method', 'POST', 'repos/acme/shop/issues/42/labels', '-f', 'labels[]=ai-generated'], cwd: emptyDir() }])
  })

  it('logs and carries on when GitHub refuses the label', async () => {
    const lines: string[] = []
    const ok = await labelAiGenerated('https://github.com/acme/shop/pull/42', (l) => lines.push(l), async () => ({ code: 1, stdout: '', stderr: 'HTTP 403' }))
    expect(ok).toBe(false)
    expect(lines.join('\n')).toMatch(/ai-generated not added \(HTTP 403\); the PR's first line and the commit trailer still say so/)
  })

  it('runs nothing for a URL that is not a GitHub PR', async () => {
    let ran = false
    expect(await labelAiGenerated('https://example.com/x', () => undefined, async () => ((ran = true), { code: 0, stdout: '', stderr: '' }))).toBe(false)
    expect(ran).toBe(false)
  })
})

describe('the PR body and commit trailer', () => {
  it('puts the line first and names the local agent', () => {
    expect(withAiGeneratedLine('## What broke').startsWith(AI_GENERATED_LINE)).toBe(true)
    expect(aiGeneratedTrailer('Claude Code')).toBe('AI-generated: Mushi Mushi (Claude Code)')
  })
})
