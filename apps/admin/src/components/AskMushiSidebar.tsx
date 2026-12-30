/**
 * FILE: apps/admin/src/components/AskMushiSidebar.tsx
 * PURPOSE: Cmd/Ctrl+J right-anchored chat drawer — "Ask Mushi". Replaces
 *          the previous AIAssistSidebar with:
 *            • Persistent thread (hybrid model — flat rows tagged with
 *              route/project/selection, grouped by thread_id on read).
 *            • Streaming via SSE when MUSHI_ASK_STREAMING is on; falls
 *              back to single-shot POST otherwise.
 *            • Markdown rendering of assistant replies via streamdown.
 *            • Per-message LLM telemetry strip (model · latency · tokens
 *              · cost), and a thread-total footer.
 *            • Clarifying-question loop — chips render under the bubble
 *              and a click sends the option as the next user message.
 *            • Slash commands and @ mentions through `AskMushiComposer`.
 *            • History popover (recent threads on the current route).
 *
 *          Page context is still read from the publish/subscribe registry
 *          (`usePageContext()`), so the assistant always sees what the
 *          user sees — filters, focused entity, page-published quick
 *          actions and `@`-mentionables.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { SafeMarkdown } from './ui/SafeMarkdown'
import { AI_ATTR, AiPanelNotice } from '../lib/aiTextMark'
import { apiFetch } from '../lib/supabase'
import { Drawer } from './Drawer'
import { ConfirmDialog } from './ConfirmDialog'
import { Btn, Loading, Tooltip } from './ui'
import { usePageContext, contextFilterChips, type PageContext } from '../lib/pageContext'
import { formatLlmCost, consoleDate } from '../lib/format'
import { langfuseTraceUrl, RESOLVED_API_URL, RESOLVED_SUPABASE_ANON_KEY } from '../lib/env'
import { debugLog, debugError } from '../lib/debug'
import { Sentry } from '../lib/sentry'
import { AskMushiComposer } from './AskMushiComposer'
import { SLASH_COMMANDS, pageActionCommands, type SlashCommand } from '../lib/askMushiCommands'
import { ClarifyChips } from './ClarifyChips'
import { AskMushiSetupAnswer } from './AskMushiSetup'
import { useActiveProjectId } from './ProjectSwitcher'
import { InlineProof } from './report-detail/ReportSurface'
import { EmptySectionMessage } from './report-detail/ReportClassification'
import {
  isAskMushiStreamingEnabled,
  openAskMushiStream,
  type AskMushiStreamHandle,
} from '../lib/askMushiStream'
import type {
  AskMushiMessage,
  AskMushiSendBody,
  AskMushiSendResponse,
  AskMushiThreadSummary,
  AskMushiIntent,
} from '../lib/askMushiTypes'
import { SETUP_SUGGESTION, answerToQuestion, readSetupMessage, setupOf, type AskMushiSetup } from '../lib/askMushiSetup'
import { useEntitlements } from '../lib/useEntitlements'
import { useTheme } from '../lib/useTheme'
import { reportDetailPath } from '../lib/reportUrl'
import { fixDeepLinkPath } from '../lib/fixDeepLink'
import { questionTooLong } from '../lib/questionLimit'
import { askMushiShikiThemes, formatAssistantMarkdown, formatThreadTitle } from '../lib/askMushiTerminalTheme'

interface Props {
  open: boolean
  onClose: () => void
  /** Current route path — sent as a fallback when no page has published
   *  richer context via `usePublishPageContext`. */
  route: string
  /** Optional seed message from Cmd+K "Continue in sidebar" (composer pre-fill). */
  seedMessage?: string | null
  /** When set, hydrate the palette assist thread instead of starting empty. */
  seedThreadId?: string | null
}

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  // Fallback for older browsers — good enough for thread ids since the
  // server validates the regex shape and ignores collisions.
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
}

function buildContextPayload(activeCtx: PageContext | null) {
  if (!activeCtx) return null
  return {
    title: activeCtx.title,
    summary: activeCtx.summary ?? activeCtx.about,
    filters: activeCtx.filters,
    selection: activeCtx.selection ?? null,
  }
}

export function AskMushiSidebar({ open, onClose, route, seedMessage, seedThreadId }: Props) {
  const pageCtx = usePageContext()
  const activeCtx = pageCtx && pageCtx.route === route ? pageCtx : null
  // The page's own actions live in the composer's "/" menu, not as a row of chips.
  const pageCommands = useMemo(() => pageActionCommands(activeCtx?.actions ?? []), [activeCtx?.actions])
  const { resolved: appTheme } = useTheme()
  const shikiTheme = useMemo(() => askMushiShikiThemes(appTheme), [appTheme])

  const [messages, setMessages] = useState<AskMushiMessage[]>([])
  const [input, setInput] = useState('')
  const [pending, setPending] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [threadId, setThreadId] = useState<string>(() => uuid())
  const [intentOverride, setIntentOverride] = useState<AskMushiIntent | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inflightRef = useRef<AbortController | null>(null)
  const streamRef = useRef<AskMushiStreamHandle | null>(null)
  const paletteHandoffRef = useRef<string | null>(null)
  // The setup plan on screen that waits: the only one a new wish may replace.
  const seenPlanRef = useRef<string | null>(null)
  const onPlanSeen = useCallback((id: string, waits: boolean) => {
    if (waits) seenPlanRef.current = id
    // An older plan that ran out says nothing about the newer one.
    else if (seenPlanRef.current === id) seenPlanRef.current = null
  }, [])

  useEffect(() => {
    if (!open) {
      paletteHandoffRef.current = null
      return
    }
    if (seedThreadId) return
    if (seedMessage?.trim()) {
      setInput(seedMessage.trim())
    }
    // Focus the composer's own textarea. A document-wide query found the
    // page's first form textarea instead (the report triage note).
    const t = setTimeout(() => inputRef.current?.focus(), 120)
    return () => clearTimeout(t)
  }, [open, seedMessage, seedThreadId])

  useEffect(() => {
    if (open) return
    inflightRef.current?.abort()
    streamRef.current?.cancel()
    inflightRef.current = null
    streamRef.current = null
  }, [open])

  useEffect(() => () => {
    inflightRef.current?.abort()
    streamRef.current?.cancel()
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages, pending])

  const startNewThread = useCallback(() => {
    inflightRef.current?.abort()
    streamRef.current?.cancel()
    setMessages([])
    seenPlanRef.current = null
    setInput('')
    setRefused(null)
    setThreadId(uuid())
    setIntentOverride(null)
  }, [])

  const sendTurn = useCallback(
    async (text: string, given: AskMushiIntent = 'default', setup: { asked?: boolean; startOver?: boolean } = {}) => {
      const trimmed = text.trim()
      if (!trimmed || pending) return
      const intent = given === 'setup' ? given : (intentOverride ?? given)
      // Not sent, so the text stays in the composer.
      const tooLong = questionTooLong(trimmed)
      setRefused(tooLong)
      if (tooLong) return

      const userMsg: AskMushiMessage = {
        id: uuid(),
        role: 'user',
        content: trimmed,
      }
      const next = [...messages, userMsg]
      setMessages(next)
      setInput('')
      setPending(true)

      inflightRef.current?.abort()
      streamRef.current?.cancel()

      const ctxPayload = buildContextPayload(activeCtx)
      const body: AskMushiSendBody = {
        threadId,
        route,
        mode: 'chat',
        context: ctxPayload,
        intent,
        messages: next.map((m) => ({ role: m.role, content: m.content })),
        ...(intent === 'setup' && seenPlanRef.current ? { seenPlanId: seenPlanRef.current } : {}),
        ...(intent === 'setup' && setup.asked ? { setupAsked: true } : {}),
        ...(intent === 'setup' && setup.startOver ? { startOver: true } : {}),
      }

      // Streaming path. Falls back to non-stream POST on any error so the
      // UX is identical when the SSE flag is off or the backend isn't
      // ready yet — only the typewriter effect drops.
      // A plan comes whole, never word by word.
      const useStream = intent !== 'setup' && isAskMushiStreamingEnabled()
      debugLog('ask-mushi', `Sending turn (${useStream ? 'stream' : 'POST'})`, {
        endpoint: `${RESOLVED_API_URL}/v1/admin/ask-mushi/messages${useStream ? '/stream' : ''}`,
        intent,
        route,
        threadId,
        messageCount: next.length,
        streaming: useStream,
        anonKeyPrefix: RESOLVED_SUPABASE_ANON_KEY.slice(0, 10) + '…',
      })
      const appendPostAssistant = (data: AskMushiSendResponse) => {
        if (data.threadId && data.threadId !== threadId) setThreadId(data.threadId)
        const reply = data.reply
        const assistant: AskMushiMessage = {
          id: uuid(),
          role: 'assistant',
          content: data.message.content,
          aiGenerated: data.model !== null,
          setup: setupOf(data.meta),
          model: data.model,
          fallbackUsed: data.fallbackUsed,
          inputTokens: data.inputTokens,
          outputTokens: data.outputTokens,
          cacheReadTokens: data.cacheReadTokens,
          cacheCreateTokens: data.cacheCreateTokens,
          costUsd: data.costUsd,
          latencyMs: data.model === null ? null : data.latencyMs,
          clarify:
            reply.kind === 'clarify'
              ? { question: reply.question, options: reply.options }
              : null,
        }
        setMessages((prev) => [...prev, assistant])
      }

      const runPostTurn = async () => {
        const ctrl = new AbortController()
        inflightRef.current = ctrl
        try {
          const res = await apiFetch<AskMushiSendResponse>('/v1/admin/ask-mushi/messages', {
            method: 'POST',
            body: JSON.stringify(body),
            signal: ctrl.signal,
          })
          if (ctrl.signal.aborted) return
          if (!res.ok || !res.data) {
            if (intent === 'setup') {
              if (res.error?.code === 'SECRET_DETECTED') {
                // Not sent on with the next question either: it goes back to the composer.
                setMessages(messages)
                setInput(trimmed)
                setRefused(res.error.message)
              } else {
                setMessages((prev) => [...prev, setupFailure(res.error?.code, res.error?.message)])
              }
              return
            }
            setMessages((prev) => [
              ...prev,
              {
                id: uuid(),
                role: 'assistant',
                content: `(couldn't reach the assistant: ${res.error?.message ?? 'unknown error'})`,
              },
            ])
            return
          }
          appendPostAssistant(res.data)
        } catch (e) {
          if (ctrl.signal.aborted) return
          if (intent === 'setup') {
            setMessages((prev) => [...prev, setupFailure()])
            return
          }
          setMessages((prev) => [
            ...prev,
            {
              id: uuid(),
              role: 'assistant',
              content: `(network error: ${e instanceof Error ? e.message : 'unknown'})`,
            },
          ])
        } finally {
          if (inflightRef.current === ctrl) inflightRef.current = null
          setPending(false)
          setIntentOverride(null)
        }
      }

      if (useStream) {
        const assistantId = uuid()
        setMessages((prev) => [
          ...prev,
          { id: assistantId, role: 'assistant', content: '', streaming: true, aiGenerated: true },
        ])
        let accumulated = ''
        try {
          const handle = await openAskMushiStream(body, {
            onStart: ({ threadId: tid }) => {
              if (tid && tid !== threadId) setThreadId(tid)
            },
            onDelta: (delta) => {
              accumulated += delta
              const content = formatAssistantMarkdown(accumulated, { partial: true })
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content } : m,
                ),
              )
            },
            onMeta: (meta) => {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        model: meta.model ?? null,
                        fallbackUsed: meta.fallbackUsed ?? null,
                        latencyMs: meta.latencyMs ?? null,
                        inputTokens: meta.inputTokens ?? null,
                        outputTokens: meta.outputTokens ?? null,
                        cacheReadTokens: meta.cacheReadTokens ?? null,
                        cacheCreateTokens: meta.cacheCreateTokens ?? null,
                        costUsd: meta.costUsd ?? null,
                      }
                    : m,
                ),
              )
            },
            onDone: () => {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, content: formatAssistantMarkdown(accumulated), streaming: false } : m)),
              )
              setPending(false)
              // Streaming path returns early below, bypassing the
              // non-stream `finally` that resets per-turn overrides.
              // Without this clear, an intent override from a slash
              // command (e.g. `/tldr`) would silently apply to every
              // subsequent turn until the user reloaded.
              setIntentOverride(null)
            },
            onError: (err) => {
              debugError('ask-mushi:stream', 'Stream failed — falling back to POST', err)
              streamRef.current?.cancel()
              // Drop the empty/half-rendered streaming bubble; POST will append
              // a complete assistant turn (same contract as non-stream path).
              setMessages((prev) => prev.filter((m) => m.id !== assistantId))
              void runPostTurn()
            },
          })
          streamRef.current = handle
          return
        } catch (err) {
          // Drop the half-rendered assistant bubble and fall back to POST.
          setMessages((prev) => prev.filter((m) => m.id !== assistantId))
          console.warn('Ask Mushi stream init failed, falling back to POST', err)
          Sentry.captureMessage('Ask Mushi stream init failed, falling back to POST', {
            level: 'warning',
            tags: { route: 'ask-mushi', fallback: 'post' },
            extra: { err: err instanceof Error ? err.message : String(err) },
          })
        }
      }

      // Non-stream path — single round-trip POST.
      await runPostTurn()
    },
    [messages, pending, route, activeCtx, threadId, intentOverride],
  )

  /** The choices, before anything is sent: `typed` is what they wrote, if they did. */
  const offerSetup = useCallback((typed?: string) => {
    setInput('')
    setMessages((prev) => [
      ...prev,
      ...(typed ? [{ id: uuid(), role: 'user' as const, content: typed }] : []),
      { id: uuid(), role: 'assistant', content: 'What should change? Say it in your own words, or press one:', setup: { status: 'start' } },
    ])
    inputRef.current?.focus()
  }, [])

  /** What was typed: a wish for the app's settings goes out as one, everything else as a question. */
  const send = useCallback(
    (text: string) => {
      if (pending) return
      const setup = readSetupMessage(text, messages)
      if (!setup) return void sendTurn(text)
      if (setup.wish === null) return offerSetup(text.trim())
      void sendTurn(setup.wish, 'setup', { asked: setup.asked })
    },
    [pending, messages, sendTurn, offerSetup],
  )

  // Slash-command handler. Two shapes: prepend (rewrite + send) and local
  // (clear / help). There is no model override: the server picks the model.
  //
  // `strippedInput` is the textarea value with the slash token already
  // removed, supplied by the composer. We must use it instead of the
  // `input` state — `setInput(stripped)` from the composer is batched
  // alongside this callback, so the closure here would still see the
  // un-stripped text and embed the residual `/tldr` token in the
  // composed message sent to the LLM.
  const handleSlashCommand = useCallback(
    (cmd: SlashCommand, strippedInput: string) => {
      const eff = cmd.effect
      if (eff.kind === 'local') {
        if (eff.action === 'clear') {
          startNewThread()
        } else if (eff.action === 'history') {
          setHistoryOpen(true)
        } else if (eff.action === 'help') {
          const helpBody = [...pageCommands, ...SLASH_COMMANDS].map(
            (c) => `- \`${c.command}\` — ${c.hint}`,
          ).join('\n')
          setMessages((prev) => [
            ...prev,
            {
              id: uuid(),
              role: 'assistant',
              content: `**Slash commands**\n\n${helpBody}`,
            },
          ])
        }
        return
      }
      if (eff.kind === 'page') {
        eff.run()
        return
      }
      if (eff.kind === 'setup') {
        if (strippedInput.trim()) void sendTurn(strippedInput, 'setup')
        else offerSetup()
        return
      }
      if (eff.kind === 'prepend') {
        const composed = `${eff.text}\n\n${strippedInput.trim()}`.trim()
        if (eff.intent) setIntentOverride(eff.intent)
        void sendTurn(composed, eff.intent ?? 'default')
      }
    },
    [sendTurn, startNewThread, pageCommands, offerSetup],
  )

  const onSubmit = useCallback(() => {
    send(input)
  }, [input, send])

  /** The wish an answer belongs to, sent again: after no answer, or over the plan that waited. */
  const sendAgain = useCallback(
    (at: number, intent: AskMushiIntent, startOver = false) => {
      const wish = messages.slice(0, at).reverse().find((m) => m.role === 'user')?.content
      if (wish) void sendTurn(wish, intent, { startOver })
    },
    [messages, sendTurn],
  )

  // Thread totals — derived from the local message list. Reload-from-history
  // hydrates the same telemetry fields so this number stays correct even
  // for restored conversations.
  const threadTotals = useMemo(() => {
    let latency = 0
    let tokens = 0
    let cost = 0
    for (const m of messages) {
      latency += m.latencyMs ?? 0
      tokens += (m.inputTokens ?? 0) + (m.outputTokens ?? 0)
      cost += m.costUsd ?? 0
    }
    return { latency, tokens, cost }
  }, [messages])

  const hydrateThread = useCallback(async (id: string) => {
    setHistoryOpen(false)
    inflightRef.current?.abort()
    streamRef.current?.cancel()
    seenPlanRef.current = null
    setInput('')
    setRefused(null)
    setPending(true)
    try {
      const res = await apiFetch<{
        messages: Array<{
          id: string
          role: 'user' | 'assistant' | 'system'
          content: string
          model: string | null
          fallback_used: boolean | null
          input_tokens: number | null
          output_tokens: number | null
          cache_read_tokens: number | null
          cache_create_tokens: number | null
          cost_usd: number | null
          latency_ms: number | null
          langfuse_trace_id: string | null
          meta: Record<string, unknown> | null
        }>
      }>(`/v1/admin/ask-mushi/threads/${id}`, { cache: 'no-store' })
      if (!res.ok || !res.data) {
        setMessages([
          {
            id: uuid(),
            role: 'system',
            content: 'Could not load that thread. Open **History** and try again.',
          },
        ])
        return
      }
      if (res.data.messages.length === 0) {
        setThreadId(id)
        setMessages([
          {
            id: uuid(),
            role: 'system',
            content: 'That thread is empty — send a message to continue it.',
          },
        ])
        return
      }
      const hydrated: AskMushiMessage[] = res.data.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content:
          m.role === 'assistant' ? formatAssistantMarkdown(m.content) : m.content,
        // A setup answer that needed no model is our own text.
        aiGenerated: m.role === 'assistant' && (m.model !== null || setupOf(m.meta) === null),
        setup: setupOf(m.meta),
        model: m.model,
        fallbackUsed: m.fallback_used,
        inputTokens: m.input_tokens,
        outputTokens: m.output_tokens,
        cacheReadTokens: m.cache_read_tokens,
        cacheCreateTokens: m.cache_create_tokens,
        costUsd: m.cost_usd,
        latencyMs: m.latency_ms,
        langfuseTraceId: m.langfuse_trace_id,
        clarify:
          m.meta && (m.meta as Record<string, unknown>).kind === 'clarify' && Array.isArray((m.meta as Record<string, unknown>).options)
            ? {
                question: m.content,
                options: (m.meta as { options: string[] }).options,
              }
            : null,
      }))
      setMessages(hydrated)
      setThreadId(id)
    } finally {
      setPending(false)
    }
  }, [])

  useEffect(() => {
    if (!open || !seedThreadId) return
    if (paletteHandoffRef.current === seedThreadId) return
    paletteHandoffRef.current = seedThreadId
    setInput('')
    void hydrateThread(seedThreadId)
  }, [open, seedThreadId, hydrateThread])

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="md"
      dimmed={false}
      surface="ask-mushi"
      panelClassName="ask-mushi-terminal"
      // "Ask Mushi ×" in the app's own type (owner 2026-12-06): no terminal prompt, no route.
      title={<span className="ask-mushi-header-title">Ask Mushi</span>}
      headerAction={
        <div className="flex items-center gap-2">
          <Btn
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setHistoryOpen((v) => !v)}
            className="text-2xs px-0 h-auto border-0 underline-offset-2 hover:underline"
            aria-expanded={historyOpen}
            aria-haspopup="menu"
          >
            History ▾
          </Btn>
          {messages.length > 0 && (
            <Btn
              type="button"
              variant="ghost"
              size="sm"
              onClick={startNewThread}
              className="text-2xs px-0 h-auto border-0 underline-offset-2 hover:underline"
            >
              New
            </Btn>
          )}
        </div>
      }
      footer={
        <div>
          {messages.length > 0 && (
            <p className="ask-mushi-thread-meta px-3 py-1 text-3xs text-fg-muted tabular-nums" data-testid="ask-mushi-thread-meta">
              This thread: {(threadTotals.latency / 1000).toFixed(1)}s · {threadTotals.tokens.toLocaleString()} tokens ·{' '}
              {formatLlmCost(threadTotals.cost)}
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              onSubmit()
            }}
          >
            <AskMushiComposer
              ref={inputRef}
              value={input}
              onChange={(next) => {
                setInput(next)
                setRefused(null)
              }}
              onSubmit={onSubmit}
              onSlashCommand={handleSlashCommand}
              disabled={pending}
              placeholder="Ask a question, or type / for commands"
              mentionables={activeCtx?.mentionables}
              pageCommands={pageCommands}
            />
            {refused && <p role="alert" className="px-3 pb-2 text-xs text-danger">{refused}</p>}
            <div className="flex items-center justify-between gap-2 px-3 pb-2">
              {/* EU AI Act Art. 50: always visible, one muted line under the composer. */}
              <AiPanelNotice compact className="min-w-0 text-3xs leading-snug text-fg-muted" />
              {intentOverride && intentOverride !== 'default' && (
                <span className="shrink-0 text-2xs text-brand">intent: {intentOverride}</span>
              )}
              <Btn kind="run" glyph="plane"
                type="submit"
                size="sm"
                variant="primary"
                className="shrink-0"
                disabled={pending || input.trim().length === 0}
              >
                {pending ? '…' : 'Send'}
              </Btn>
            </div>
          </form>
        </div>
      }
    >
      <div ref={scrollRef} className="ask-mushi-scroll h-full overflow-y-auto px-4 py-3 space-y-3">
        {historyOpen && (
          <HistoryPopover
            route={route}
            currentThreadId={threadId}
            onPick={hydrateThread}
            onClose={() => setHistoryOpen(false)}
            onDeleted={(id) => {
              if (id === threadId) startNewThread()
            }}
          />
        )}

        {messages.length === 0 && (
          <EmptyPrompt route={route} ctx={activeCtx} onSend={(t) => { void sendTurn(t) }} onSetup={() => offerSetup()} />
        )}

        {messages.map((m, i) => (
          <MessageRow
            key={m.id}
            message={m}
            shikiTheme={shikiTheme}
            onCopy={() => navigator.clipboard?.writeText(m.content)}
            // Only our own question belongs to a wish. The model behind an ordinary answer read bug
            // reports and pages, so its choices go out as a question, whatever they say.
            onClarifyPick={(option) =>
              void (m.setup?.status === 'ask'
                ? sendTurn(answerToQuestion(option, messages.slice(0, i)), 'setup', { asked: true })
                : sendTurn(option))
            }
            disabled={pending}
            setupAnswer={m.setup ? (
              <AskMushiSetupAnswer
                setup={m.setup}
                planBelow={messages.slice(i + 1).some((x) => x.setup?.approvalId === m.setup?.approvalId)}
                newerPlans={messages.slice(i + 1).filter((x) => x.setup?.approvalId).length}
                disabled={pending}
                onPlanSeen={onPlanSeen}
                onWish={(wish) => void sendTurn(wish, 'setup')}
                onAgain={(startOver) => sendAgain(i, 'setup', startOver)}
                onAsk={() => sendAgain(i, 'default')}
                onLeave={() => {
                  if (window.matchMedia?.('(max-width: 639px)').matches) onClose()
                }}
              />
            ) : null}
          />
        ))}

        {pending && messages[messages.length - 1]?.role === 'user' && (
          <div className="flex items-center gap-2 text-2xs text-fg-muted">
            <Loading text="Thinking…" />
          </div>
        )}
      </div>
    </Drawer>
  )
}

interface EmptyPromptProps {
  route: string
  ctx: PageContext | null
  /** Send a suggested question at once. */
  onSend: (t: string) => void
  /** Show what can be set up; nothing is sent. */
  onSetup: () => void
}

/**
 * One short line and three questions as text buttons (owner 2026-12-06). Commands are found by
 * typing "/", past chats with /history; what goes with each question is in the line's tooltip.
 */
function EmptyPrompt({ route, ctx, onSend, onSetup }: EmptyPromptProps) {
  const appId = useActiveProjectId()
  const { projectRole } = useEntitlements()
  const questions = (ctx?.questions && ctx.questions.length > 0 ? ctx.questions : suggestionsFor(route)).slice(0, 3)
  // Owners and admins of the open app; first where a person comes to set things up.
  const setup = appId && (projectRole === 'owner' || projectRole === 'admin') ? [SETUP_SUGGESTION] : []
  const suggestions = /^\/(settings|onboarding)\b/.test(route) ? [...setup, ...questions] : [...questions, ...setup]
  const sent = [
    ctx?.summary ?? ctx?.about,
    ...contextFilterChips(ctx?.filters).map((c) => `${c.key}: ${c.value}`),
    ctx?.selection ? `${ctx.selection.kind} ${ctx.selection.label}` : null,
  ].filter(Boolean)
  return (
    <div className="space-y-2" data-testid="ask-mushi-empty">
      <p
        className="text-sm text-fg"
        title={sent.length > 0 ? `Sent with each question: ${sent.join(' · ')}` : undefined}
      >
        Ask about {ctx?.title ?? 'this page'}.
      </p>
      <ul aria-label="Suggested questions" className="space-y-1">
        {suggestions.map((q) => (
          <li key={q}>
            {/* Clickable at rest (lead 2026-12-06): an arrow, a pointer, a hover fill; no box. */}
            <button
              type="button"
              onClick={() => (q === SETUP_SUGGESTION ? onSetup() : onSend(q))}
              data-testid="ask-mushi-suggestion"
              className="flex w-full max-sm:min-h-10 cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-fg-secondary hover:bg-surface-overlay hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
            >
              <span aria-hidden className="text-accent-foreground">→</span>
              <span className="min-w-0">{q}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

interface MessageRowProps {
  message: AskMushiMessage
  shikiTheme: ReturnType<typeof askMushiShikiThemes>
  onCopy: () => void
  onClarifyPick: (option: string) => void
  disabled?: boolean
  /** The plan, the links or the choices of a setup turn. */
  setupAnswer?: ReactNode
}

/** Two texts for a setup that brought nothing: refused with its reason, or no answer at all. */
function setupFailure(code?: string, message?: string): AskMushiMessage {
  const refused = Boolean(message && (code === 'RATE_LIMITED' || code === 'RATE_LIMIT_UNAVAILABLE' || code === 'QUESTION_TOO_LONG'))
  return {
    id: uuid(),
    role: 'assistant',
    content: refused ? `I made no plan, and nothing changed. ${message}` : 'No answer came. Nothing changed.',
    setup: { status: refused ? 'refused' : 'no_answer' } satisfies AskMushiSetup,
  }
}

function MessageRow({ message, shikiTheme, onCopy, onClarifyPick, disabled, setupAnswer }: MessageRowProps) {
  const isUser = message.role === 'user'
  const isSystem = message.role === 'system'
  const assistantBody = useMemo(
    () => (isUser ? message.content : formatAssistantMarkdown(message.content)),
    [isUser, message.content],
  )
  if (isSystem) {
    return (
      <p className="ask-mushi-system-msg text-center italic text-xs px-2 py-1">
        {message.content}
      </p>
    )
  }
  return (
    <div className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-1`}>
      <div
        // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
        className={`ask-mushi-msg ask-mushi-msg--${isUser ? 'user' : 'assistant'} max-w-[88%] rounded-sm px-2.5 py-2 leading-relaxed`}
        {...(!isUser && message.aiGenerated ? AI_ATTR : {})}
      >
        {isUser ? (
          <span className="whitespace-pre-wrap">{message.content}</span>
        ) : (
          <SafeMarkdown
            className="prose-mushi prose-mushi-chat"
            parseIncompleteMarkdown={Boolean(message.streaming)}
            shikiTheme={shikiTheme}
          >
            {assistantBody || (message.streaming ? '…' : '')}
          </SafeMarkdown>
        )}
      </div>

      {!isUser && message.clarify && (
        <ClarifyChips
          question={message.clarify.question === message.content ? undefined : message.clarify.question}
          options={message.clarify.options}
          onPick={onClarifyPick}
          disabled={disabled}
        />
      )}

      {setupAnswer}

      {!isUser && !message.streaming && !message.setup && (
        <MessageActions message={message} onCopy={onCopy} />
      )}

      {!isUser && !message.streaming && hasTelemetry(message) && (
        <MessageMetaStrip message={message} />
      )}
    </div>
  )
}

function hasTelemetry(m: AskMushiMessage): boolean {
  return Boolean(
    m.model || m.latencyMs != null || m.inputTokens != null || m.outputTokens != null || m.costUsd != null,
  )
}

function MessageMetaStrip({ message }: { message: AskMushiMessage }) {
  const traceUrl = langfuseTraceUrl(message.langfuseTraceId)
  const parts: string[] = []
  if (message.model) parts.push(message.model)
  if (message.latencyMs != null) parts.push(`${(message.latencyMs / 1000).toFixed(1)}s`)
  if (message.inputTokens != null && message.outputTokens != null) {
    let tok = `${message.inputTokens} → ${message.outputTokens} tok`
    if (message.cacheReadTokens) tok += ` (cached ${message.cacheReadTokens})`
    parts.push(tok)
  }
  if (message.costUsd != null) parts.push(formatLlmCost(message.costUsd))
  if (message.fallbackUsed) parts.push('fallback')
  return (
    <InlineProof className="ask-mushi-msg-meta tabular-nums flex items-center gap-1.5 border-0 bg-transparent px-0 py-0">
      <span>{parts.join(' · ')}</span>
      {traceUrl && (
        <Tooltip content={`Open Langfuse trace ${message.langfuseTraceId}`}>
          <a
            href={traceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-fg-muted hover:text-fg"
          >
            ⓘ
          </a>
        </Tooltip>
      )}
    </InlineProof>
  )
}

/** In-app destination for an answer citation, or null when it has none. */
function citationPath(c: { kind: string; id: string }): string | null {
  if (c.kind === 'report') return reportDetailPath(c.id)
  if (c.kind === 'fix') return fixDeepLinkPath(c.id)
  return null
}

function MessageActions({ message, onCopy }: { message: AskMushiMessage; onCopy: () => void }) {
  return (
    <div className="ask-mushi-msg-actions flex items-center gap-1.5">
      <Btn
        type="button"
        variant="ghost"
        size="sm"
        onClick={onCopy}
        className="text-2xs px-0 h-auto border-0 underline-offset-2 hover:underline"
      >
        Copy
      </Btn>
      {message.citations?.map((c) => {
        const to = citationPath(c)
        if (!to) return null
        // <Link>, not <a>: a bare /reports/<id> href skips the router basename
        // and opens outside the console in production.
        return (
          <Link
            key={`${c.kind}:${c.id}`}
            to={to}
            className="text-2xs text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity"
          >
            Open {c.kind} ↗
          </Link>
        )
      })}
    </div>
  )
}

function HistoryPopover({
  route,
  currentThreadId,
  onPick,
  onClose,
  onDeleted,
}: {
  route: string
  currentThreadId: string
  onPick: (id: string) => void
  onClose: () => void
  onDeleted?: (id: string) => void
}) {
  const [threads, setThreads] = useState<AskMushiThreadSummary[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  // Deletes only the signed-in person's own messages in the thread (DELETE /v1/admin/ask-mushi/threads/:id).
  const deleteThread = async (id: string) => {
    setDeleting(true)
    setDeleteError(null)
    const res = await apiFetch(`/v1/admin/ask-mushi/threads/${id}`, { method: 'DELETE' })
    setDeleting(false)
    setConfirmId(null)
    if (!res.ok) {
      setDeleteError('Could not delete the thread. Try again in a moment.')
      return
    }
    setThreads((prev) => (prev ?? []).filter((t) => t.threadId !== id))
    onDeleted?.(id)
  }
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void apiFetch<{ threads: AskMushiThreadSummary[] }>(
      `/v1/admin/ask-mushi/threads?route=${encodeURIComponent(route)}&limit=20`,
    ).then((res) => {
      if (cancelled) return
      if (res.ok && res.data?.threads) setThreads(res.data.threads)
      else setThreads([])
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [route])

  return (
    <section
      className="ask-mushi-history-popover rounded-md border p-2 text-xs"
      aria-label="Recent threads"
    >
      <div className="flex items-center justify-between mb-1.5">
        <span className="ask-mushi-section-label">
          Recent on {route}
        </span>
        <Btn
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="text-2xs px-0 h-auto border-0"
        >
          Close
        </Btn>
      </div>
      {loading ? (
        <EmptySectionMessage text="Loading…" />
      ) : threads && threads.length > 0 ? (
        <ul className="space-y-0.5">
          {threads.map((t) => (
            <li key={t.threadId} className="flex items-start gap-1">
              {/* mushi-ui: chrome icon button — Btn variant TBD (history thread list row) */}
              <button
                type="button"
                onClick={() => onPick(t.threadId)}
                className={`ask-mushi-history-item min-w-0 flex-1 text-left rounded-sm px-2 py-1.5 motion-safe:transition-opacity ${
                  t.threadId === currentThreadId ? 'ask-mushi-history-item--active' : ''
                }`}
              >
                <div className="ask-mushi-resume-btn__title truncate">{formatThreadTitle(t.title)}</div>
                <div className="ask-mushi-resume-btn__meta flex flex-wrap gap-1 tabular-nums mt-0.5">
                  <span>{consoleDate(t.lastAt, { time: true })}</span>
                  <span className="opacity-60">·</span>
                  <span>{t.messageCount} msg</span>
                  {t.totalCostUsd > 0 && (
                    <>
                      <span className="opacity-60">·</span>
                      <span className="ask-mushi-resume-btn__cost">{formatLlmCost(t.totalCostUsd)}</span>
                    </>
                  )}
                </div>
              </button>
              <Btn kind="destructive"
                type="button"
                variant="ghost"
                size="sm"
                className="text-2xs shrink-0"
                aria-label={`Delete thread ${formatThreadTitle(t.title)}`}
                onClick={() => setConfirmId(t.threadId)}
              >
                Delete
              </Btn>
            </li>
          ))}
        </ul>
      ) : (
        <EmptySectionMessage text="No recent threads on this page." />
      )}
      {deleteError && (
        <p className="mt-1 text-xs text-danger" role="alert">
          {deleteError}
        </p>
      )}
      {confirmId && (
        <ConfirmDialog confirmKind="destructive"
          title="Delete this thread?"
          body="Your messages in it and Mushi Mushi's answers go for good."
          confirmLabel="Delete thread"
          tone="danger"
          loading={deleting}
          onCancel={() => setConfirmId(null)}
          onConfirm={() => void deleteThread(confirmId)}
        />
      )}
    </section>
  )
}

function suggestionsFor(route: string): string[] {
  if (route.startsWith('/reports')) {
    return [
      'What do the status values (new/queued/triaged/resolved) mean?',
      'How does severity classification work?',
      'Summarize the highest-priority reports right now',
    ]
  }
  if (route.startsWith('/fixes')) {
    return [
      'Why did the latest fix fail?',
      'What does "CI passing" mean for a fix?',
      'Show me the longest-running in-flight fixes',
    ]
  }
  if (route.startsWith('/repo')) {
    return ['Which branches have open PRs awaiting review?', 'Explain the repo sync status']
  }
  if (route.startsWith('/dashboard') || route === '/') {
    return [
      'What are the key health signals I should watch?',
      'Is the auto-fix pipeline healthy today?',
    ]
  }
  return ['Summarize this page', 'What should I do next here?']
}
