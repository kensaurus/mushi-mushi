/**
 * A self-host on its own model server (`mushi.sh llm`) stores the model that
 * answered on its reports and judge scores (BL-251). They held Mushi's OpenAI
 * ids, `gpt-6-luna` and `gpt-6.1-terra`, which that server never called.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const nameOn = async (env: Record<string, string>) => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })
  vi.resetModules()
  return (await import('../../supabase/functions/_shared/openai-model-id.ts')).servedModelName
}
afterEach(() => vi.unstubAllGlobals())

describe('the model name on a report', () => {
  it('is the operator’s own model, or their rename for that id', async () => {
    const name = await nameOn({ MUSHI_OPENAI_MODEL: 'gemma4-mushi:12b', MUSHI_OPENAI_MODEL_MAP: 'gpt-6.1-terra=qwen3:14b' })
    expect(name('gpt-6-luna')).toBe('gemma4-mushi:12b')
    expect(name('gpt-6.1-terra')).toBe('qwen3:14b')
  })

  it('stays what ran for a Claude call and for the sort without AI', async () => {
    const name = await nameOn({ MUSHI_OPENAI_MODEL: 'gemma4-mushi:12b' })
    for (const id of ['claude-haiku-4-5', 'heuristic', 'precomputed']) expect(name(id)).toBe(id)
  })

  it('is unchanged on a server without an operator’s model', async () => {
    const name = await nameOn({})
    for (const id of ['gpt-6-luna', 'openai/gpt-6-luna', 'claude-sonnet-5-5']) expect(name(id)).toBe(id)
  })

  it.each([
    ['fast-filter', /stage1_model: servedModelName\(usedModel\)/g, /stage1_model: usedModel/, 1],
    ['classify-report', /stage2_model: servedModelName\(usedModel\)/g, /^ {10}stage2_model: usedModel/m, 1],
    ['judge-batch', /judge_model: servedModelName\(usedJudgeModel\)/g, /judge_model: usedJudgeModel/, 2],
  ])('is what %s writes', (fn, writes, asked, times) => {
    const src = readFileSync(resolve(FUNCTIONS, fn, 'index.ts'), 'utf8')
    expect(src.match(writes) ?? []).toHaveLength(times)
    expect(src).not.toMatch(asked)
  })
})
