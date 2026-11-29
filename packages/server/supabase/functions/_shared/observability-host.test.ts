import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts'
import { platformLangfuseBaseUrl } from './observability.ts'

const env = (vars: Record<string, string>) => (n: string) => vars[n]

Deno.test('platformLangfuseBaseUrl: LANGFUSE_HOST alone is used (probe used to ignore it)', () => {
  assertEquals(platformLangfuseBaseUrl(env({ LANGFUSE_HOST: 'https://us.cloud.langfuse.com' })), 'https://us.cloud.langfuse.com')
})

Deno.test('platformLangfuseBaseUrl: a blank LANGFUSE_BASE_URL falls through to LANGFUSE_HOST', () => {
  assertEquals(
    platformLangfuseBaseUrl(env({ LANGFUSE_BASE_URL: '  ', LANGFUSE_HOST: 'https://us.cloud.langfuse.com/ ' })),
    'https://us.cloud.langfuse.com',
  )
})

Deno.test('platformLangfuseBaseUrl: LANGFUSE_BASE_URL wins, default is Langfuse Cloud', () => {
  assertEquals(platformLangfuseBaseUrl(env({ LANGFUSE_BASE_URL: 'https://lf.example.com', LANGFUSE_HOST: 'https://x' })), 'https://lf.example.com')
  assertEquals(platformLangfuseBaseUrl(env({})), 'https://cloud.langfuse.com')
})
