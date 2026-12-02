/**
 * Voice audio goes to speech-to-text and nowhere else (AG-F3).
 *
 * Inferring emotion from a voice is emotion recognition from biometric data,
 * which the EU AI Act bans at work and in education (Art. 5(1)(f)). Mushi
 * only transcribes: `_shared/stt.ts` is the one module that sends audio to a
 * model, and `_shared/voice-intake.ts` the one that reads the voice bucket.
 * A new audio path (an audio content part, an `/audio/` endpoint, a second
 * reader of the bucket) fails this test until it is reviewed.
 *
 * voice-intake.test.ts checks the same thing at runtime: the intent model and
 * the report get the transcript, never the bytes.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../supabase/functions', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : sources(p)
    return p.endsWith('.ts') && !p.endsWith('.test.ts') ? [p] : []
  })
}

/** Code without comments, so a doc line naming an endpoint does not count. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const rel = (p: string) => relative(ROOT, p).split(sep).join('/')

describe('voice audio reaches speech-to-text only', () => {
  const files = sources(ROOT).map((p) => ({ path: rel(p), src: code(readFileSync(p, 'utf8')) }))

  it('only _shared/stt.ts sends audio to a model', () => {
    const audioTransport = /['"`][^'"`\n]*\/audio\/|input_audio|audio_url|type:\s*['"]audio['"]/
    expect(files.filter((f) => audioTransport.test(f.src)).map((f) => f.path)).toEqual(['_shared/stt.ts'])
  })

  it('only _shared/voice-intake.ts reads voice audio back from storage', () => {
    const readsVoiceBucket = /from\(\s*(VOICE_INTAKE_BUCKET|['"]voice-intake['"])\s*\)\s*\.download\(/
    expect(files.filter((f) => readsVoiceBucket.test(f.src)).map((f) => f.path)).toEqual(['_shared/voice-intake.ts'])
  })

  it('the Stage 1 schema asks for no emotion', () => {
    const ff = files.find((f) => f.path === 'fast-filter/index.ts')!
    const schema = ff.src.slice(ff.src.indexOf('const stage1Schema'), ff.src.indexOf('type Stage1Result'))
    expect(schema).toContain('symptom')
    expect(schema).not.toMatch(/emotion/i)
    const s2 = files.find((f) => f.path === 'classify-report/index.ts')!
    expect(s2.src).not.toMatch(/Emotion:/)
  })
})
