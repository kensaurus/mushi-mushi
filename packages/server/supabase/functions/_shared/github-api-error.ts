/**
 * FILE: packages/server/supabase/functions/_shared/github-api-error.ts
 * PURPOSE: The error for a call GitHub answered with an error status. It keeps
 *          GitHub's sentence and headers, which github-refusal.ts reads to say
 *          why. Apart from that file, so a function that only calls GitHub
 *          does not carry the sentences for a person.
 *
 * The error text keeps the "GitHub PUT … → 403: …" form other code matches on.
 */

export type AnswerLike = { status: number; headers?: { get?: (name: string) => string | null } | null }

/**
 * App tokens GitHub took back before their hour was over. github.ts makes a new
 * one instead of handing these out again, so the next attempt works.
 */
export const endedAppTokens = new Set<string>()

/** GitHub answered a call with an error status. */
export class GithubApiError extends Error {
  readonly status: number
  readonly url: string
  /** GitHub's own sentence (`message` in the body); '' when it sent none. */
  readonly said: string
  /** The token that got this answer had just written to the same repo. */
  contentsWriteWorked = false
  /** An App installation's token (`ghs_…`). Mushi Mushi makes those itself, so nobody has to renew one. */
  readonly appToken: boolean
  private readonly headers: AnswerLike['headers']

  /** `credential`: the token or Authorization header the call was sent with. Only its kind is kept. */
  constructor(text: string, url: string, res: AnswerLike, body: string, credential: string | null) {
    super(text)
    this.name = 'GithubApiError'
    this.status = res.status
    this.url = url
    this.headers = res.headers
    this.said = messageOf(body)
    const app = /\bghs_\S+/.exec(credential ?? '')
    this.appToken = app !== null
    if (app && res.status === 401) endedAppTokens.add(app[0])
  }

  header(name: string): string | null {
    return this.headers?.get?.(name) ?? null
  }
}

function messageOf(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown } | null
    return typeof parsed?.message === 'string' ? parsed.message : ''
  } catch {
    return ''
  }
}
