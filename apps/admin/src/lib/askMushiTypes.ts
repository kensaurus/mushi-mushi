/**
 * FILE: apps/admin/src/lib/askMushiTypes.ts
 * PURPOSE: Wire-format types shared between the Ask Mushi composer, the
 *          sidebar, the history popover, and the streaming hook. Kept in
 *          a separate file so the slash registry can import the
 *          `AskMushiIntent` union without dragging in React.
 */

import type { AskMushiSetup } from './askMushiSetup'

type Role = 'user' | 'assistant' | 'system'

export type AskMushiIntent =
  | 'default'
  | 'tldr'
  | 'long'
  | 'pr-summary'
  | 'sql'
  | 'cite'
  | 'why-failed'
  /** A wish for the app's settings: the answer is a plan to press (ADR 0170). */
  | 'setup'

type AskMushiMode = 'chat' | 'navigate'

export interface NavStep {
  text: string
  path?: string
}

export interface NavTarget {
  label: string
  path: string
  why?: string
}

/** Structured backend reply. The clarify branch is rendered as chips
 *  instead of prose — clicking a chip is the same as typing the option as
 *  the next user message. */
type AskMushiReply =
  | { kind: 'answer'; text: string; steps?: NavStep[]; navTargets?: NavTarget[] }
  | { kind: 'clarify'; question: string; options: string[] }

/** Per-message LLM telemetry surfaced under each assistant bubble. Mirrors
 *  the columns persisted in `ask_mushi_messages` and `llm_invocations`. */
export interface AskMushiMessageMeta {
  model?: string | null
  fallbackUsed?: boolean | null
  inputTokens?: number | null
  outputTokens?: number | null
  cacheReadTokens?: number | null
  cacheCreateTokens?: number | null
  costUsd?: number | null
  latencyMs?: number | null
  langfuseTraceId?: string | null
  /** Echoed from the backend so the UI can render clarify chips. */
  meta?: Record<string, unknown> | null
}

export interface AskMushiMessage extends AskMushiMessageMeta {
  /** Local id — uuid for new turns, the DB row id for hydrated history. */
  id: string
  role: Role
  content: string
  /** When set, the assistant message is a clarify turn; chips come from
   *  `meta.options`. The composer pre-fills with the option label on click. */
  clarify?: { question: string; options: string[] } | null
  /** What a setup turn came to: the plan to press, or why there is none. */
  setup?: AskMushiSetup | null
  /** Citations / mentions returned by the backend, so the per-message
   *  action row can render `Open ↗` deeplinks. */
  citations?: Array<{ kind: string; id: string; label?: string }>
  /** True while a streamed message is still arriving; the UI keeps the
   *  caret blinking and skips the meta strip. */
  streaming?: boolean
  /** True only when a model wrote `content` (a reply, a stream, a stored
   *  assistant turn). Error and help bubbles are templates and stay unset,
   *  so they never carry the AI-generated mark (EU AI Act Art. 50(2)). */
  aiGenerated?: boolean
}

/** Wire payload posted to /v1/admin/ask-mushi/messages. Kept narrow on
 *  purpose so a malicious page context can't inject through-typed fields. */
export interface AskMushiContextPayload {
  title?: string
  summary?: string
  filters?: Record<string, unknown>
  selection?: { kind: string; id?: string; label: string } | null
}

export interface AskMushiSendBody {
  threadId?: string
  route: string
  context: AskMushiContextPayload | null
  intent: AskMushiIntent
  mode?: AskMushiMode
  /** Backend caps to last 20; the client sends the full local thread so
   *  the backend can choose its own summarisation strategy if it grows. */
  messages: Array<{ role: Role; content: string }>
  /** Setup: the waiting plan the person has on screen, the only one a new plan may replace. */
  seenPlanId?: string
  /** Setup: this answers the one question we may ask. */
  setupAsked?: boolean
  /** Setup: the plan on screen goes, with all its rows. Without it, a wish on top of an own plan changes that plan. */
  startOver?: boolean
}

export interface AskMushiSendResponse {
  threadId: string
  message: { role: 'assistant'; content: string }
  reply: AskMushiReply
  /** Null when no model was asked. */
  model: string | null
  fallbackUsed: boolean
  latencyMs: number
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheCreateTokens: number | null
  costUsd: number | null
  meta: Record<string, unknown>
}

export interface AskMushiThreadSummary {
  threadId: string
  title: string
  route: string
  pageTitle: string | null
  projectId: string | null
  lastAt: string
  firstAt: string
  messageCount: number
  totalCostUsd: number
}
