// FILE: deploy/edge/main/settings.ts
// PURPOSE: Supabase's example settings hold a made-up OpenAI key ("sk-proj-" and only x). A server that
//          was started with it has no key, and no function gets it. With an address of the operator's
//          own model server the functions still need some key to call it: "local", as `mushi.sh llm` sets.
//          deploy/selfhost/mushi.sh has the same rule for .env, which Supabase Studio reads too.

const EXAMPLE_KEY = /^sk-proj-x+$/

/** The settings every function gets. `note` says what was left out; the value is never in it. */
export function realSettings(env: Record<string, string>): { settings: Record<string, string>; note: string | null } {
  if (!EXAMPLE_KEY.test((env.OPENAI_API_KEY ?? '').trim())) return { settings: env, note: null }
  if (env.OPENAI_BASE_URL?.trim()) {
    return {
      settings: { ...env, OPENAI_API_KEY: 'local' },
      note: 'main: OPENAI_API_KEY is Supabase\'s example, not a key. Calls to OPENAI_BASE_URL use "local" instead.',
    }
  }
  const { OPENAI_API_KEY: _example, ...settings } = env
  return { settings, note: "main: OPENAI_API_KEY is Supabase's example, not a key. The server runs without an OpenAI key until you set your own." }
}
