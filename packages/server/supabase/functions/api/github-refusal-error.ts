/**
 * FILE: packages/server/supabase/functions/api/github-refusal-error.ts
 * PURPOSE: The error answer of a route whose GitHub call was refused: GitHub's
 *          reason in plain words (_shared/github-refusal.ts), with Retry-After
 *          for a rate limit. `message` replaces the sentence where the route
 *          knows a better next step.
 */

import type { Context } from 'npm:hono@4'
import type { GithubRefusal } from '../_shared/github-refusal.ts'
import { jsonError } from './shared.ts'

export function githubRefusalError(c: Context, why: GithubRefusal, message: string = why.message): Response {
  if (why.retryAfterSec) c.header('Retry-After', String(why.retryAfterSec))
  return jsonError(c, why.code, message, why.status)
}
