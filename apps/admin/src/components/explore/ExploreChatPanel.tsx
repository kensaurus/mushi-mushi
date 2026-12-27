import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { SafeMarkdown } from '../ui/SafeMarkdown'
import { AI_ATTR, AiPanelNotice } from '../../lib/aiTextMark'
import {
  Btn,
  Card,
  ChatComposer,
  ChatScrollRegion,
  ChatThreadItem,
  ChatThreadList,
  ChatTurnShell,
  CodeChip,
  Tooltip,
  WorkbenchSplit,
} from '../ui'
import { IconCheck, IconClose, IconCopy, IconEdit } from '../icons'
import { apiFetch } from '../../lib/supabase'
import { formatLlmCost, consoleDate } from '../../lib/format'
import { useTheme } from '../../lib/useTheme'
import { openCodebaseChatStream, type CodebaseChatMessage } from '../../lib/exploreCodebaseStream'
import { applyAskError, askErrorMessage } from '../../lib/exploreChatErrors'
import { apiErrorMessage } from '../../lib/humanizeApiError'
import { useToast } from '../../lib/toast'
import { usePageData } from '../../lib/usePageData'
import { bugQuestions } from '../../lib/fixFirst'
import type { ReportRow } from '../reports/types'
import { ConfirmDialog } from '../ConfirmDialog'
import { ExploreUnderstandEmpty } from './ExploreUnderstandEmpty'
import type { AskSeed, CodebaseCitation, CodebaseUnderstandError } from './exploreUnderstandTypes'

/** Open bugs the suggested questions are about (the same read as Bugs' "Fix first"). */
const OPEN_REPORTS_PATH = '/v1/admin/reports?status=open&sort=created_at&dir=desc&limit=200'

const STARTER_QUESTIONS = [
  'How does authentication work in this repo?',
  'Where is the main API entry point?',
  'What handles error reporting from the SDK?',
  'Which files would I change to add a new admin page?',
]

interface ChatTurn {
  id?: string
  role: 'user' | 'assistant'
  content: string
  citations?: CodebaseCitation[]
  streaming?: boolean
  model?: string | null
  inputTokens?: number | null
  outputTokens?: number | null
  costUsd?: number | null
  latencyMs?: number | null
  keySource?: 'byok' | 'env' | null
  /** Plain-English failure, shown under (or instead of) the answer. */
  error?: string
}

interface ChatThreadRow {
  id: string
  title: string | null
  preview: string | null
  created_at: string
  updated_at: string
}

interface Props {
  projectId: string
  /** False for a viewer: each answer costs an AI call, so they read the chats they already have. */
  mayChange: boolean
  seed?: AskSeed | null
  onSeedConsumed?: () => void
  onCitationClick?: (citation: CodebaseCitation) => void
}

export function ExploreChatPanel({
  projectId,
  mayChange,
  seed,
  onSeedConsumed,
  onCitationClick,
}: Props) {
  const toast = useToast()
  // The first suggestions ask about this app's worst open bugs, so Code map
  // starts from what is broken (console journeys 2026-10-27).
  const openReports = usePageData<{ reports: ReportRow[] }>(mayChange ? OPEN_REPORTS_PATH : null)
  const starters = useMemo(
    () => [...bugQuestions(openReports.data?.reports ?? []), ...STARTER_QUESTIONS].slice(0, 4),
    [openReports.data],
  )
  const [threadId, setThreadId] = useState<string | undefined>()
  const [threads, setThreads] = useState<ChatThreadRow[]>([])
  const [threadsLoading, setThreadsLoading] = useState(false)
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [fatalError, setFatalError] = useState<CodebaseUnderstandError | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const streamRef = useRef<{ cancel: () => void } | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  const loadThreads = useCallback(async () => {
    if (!projectId) return
    setThreadsLoading(true)
    const res = await apiFetch<{ threads: ChatThreadRow[] }>(
      `/v1/admin/projects/${projectId}/codebase/chat/threads?limit=30`,
    )
    setThreadsLoading(false)
    if (res.ok && res.data?.threads) setThreads(res.data.threads)
  }, [projectId])

  const loadThreadMessages = useCallback(async (id: string) => {
    if (!projectId) return
    setLoading(true)
    const res = await apiFetch<{
      messages: Array<{
        id: string
        role: 'user' | 'assistant'
        content: string
        citations?: CodebaseCitation[]
        model?: string | null
        input_tokens?: number | null
        output_tokens?: number | null
        cost_usd?: number | null
        latency_ms?: number | null
      }>
    }>(`/v1/admin/projects/${projectId}/codebase/chat/threads/${id}/messages`)
    setLoading(false)
    if (!res.ok || !res.data?.messages) return
    setThreadId(id)
    setTurns(
      res.data.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        citations: m.citations,
        model: m.model ?? null,
        inputTokens: m.input_tokens ?? null,
        outputTokens: m.output_tokens ?? null,
        costUsd: m.cost_usd != null ? Number(m.cost_usd) : null,
        latencyMs: m.latency_ms ?? null,
      })),
    )
  }, [projectId])

  const startNewThread = useCallback(() => {
    streamRef.current?.cancel()
    setThreadId(undefined)
    setTurns([])
    setInput('')
    setFatalError(null)
    setRenamingId(null)
  }, [])

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  const deleteThread = useCallback(
    async (id: string) => {
      if (!projectId) return
      setDeleting(true)
      const res = await apiFetch(`/v1/admin/projects/${projectId}/codebase/chat/threads/${id}`, {
        method: 'DELETE',
      })
      setDeleting(false)
      setConfirmDeleteId(null)
      if (!res.ok) {
        toast.error('Could not delete the thread', apiErrorMessage(res.error, 'Try again in a moment.'))
        return
      }
      setThreads((prev) => prev.filter((t) => t.id !== id))
      if (threadId === id) startNewThread()
    },
    [projectId, threadId, startNewThread, toast],
  )

  const saveThreadRename = useCallback(
    async (id: string) => {
      if (!projectId) return
      const title = renameDraft.trim()
      if (!title) {
        setRenamingId(null)
        return
      }
      const res = await apiFetch<{ id: string; title: string }>(
        `/v1/admin/projects/${projectId}/codebase/chat/threads/${id}`,
        { method: 'PATCH', body: JSON.stringify({ title }) },
      )
      setRenamingId(null)
      if (res.ok && res.data) {
        setThreads((prev) => prev.map((t) => (t.id === id ? { ...t, title: res.data!.title } : t)))
      } else {
        toast.error('Could not rename the thread', apiErrorMessage(res.error, 'Try again in a moment.'))
      }
    },
    [projectId, renameDraft, toast],
  )

  useEffect(() => {
    void loadThreads()
  }, [loadThreads])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [turns])

  const sendMessage = useCallback(
    async (text: string, fileFocus?: AskSeed['fileFocus']) => {
      const trimmed = text.trim()
      if (!trimmed || loading || !projectId) return

      setFatalError(null)
      setLoading(true)

      const history: CodebaseChatMessage[] = [
        ...turns.filter((t) => !t.streaming).map((t) => ({ role: t.role, content: t.content })),
        { role: 'user', content: trimmed },
      ]

      setTurns((prev) => [
        ...prev,
        { role: 'user', content: trimmed },
        { role: 'assistant', content: '', streaming: true },
      ])
      setInput('')

      let acc = ''
      streamRef.current?.cancel()
      streamRef.current = await openCodebaseChatStream(
        projectId,
        { threadId, messages: history, fileFocus },
        {
          onStart: (info) => setThreadId(info.threadId),
          onDelta: (delta) => {
            acc += delta
            setTurns((prev) => {
              const next = [...prev]
              const last = next[next.length - 1]
              if (last?.role === 'assistant') next[next.length - 1] = { ...last, content: acc }
              return next
            })
          },
          onMeta: (meta) => {
            setThreadId(meta.threadId)
            setTurns((prev) => {
              const next = [...prev]
              const last = next[next.length - 1]
              if (last?.role === 'assistant') {
                next[next.length - 1] = {
                  role: 'assistant',
                  content: acc || last.content,
                  citations: meta.citations,
                  model: meta.model ?? null,
                  inputTokens: meta.inputTokens ?? null,
                  outputTokens: meta.outputTokens ?? null,
                  costUsd: meta.costUsd ?? null,
                  latencyMs: meta.latencyMs ?? null,
                  keySource: meta.keySource ?? null,
                }
              }
              return next
            })
          },
          onDone: () => {
            setTurns((prev) =>
              prev.map((t) => (t.streaming ? { ...t, streaming: false } : t)),
            )
            setLoading(false)
            void loadThreads()
          },
          onError: (err) => {
            if (err.code === 'NO_LLM_KEY' || err.code === 'INDEX_DISABLED') {
              setFatalError({ code: err.code, message: err.message })
            }
            // Every other failure stays visible on the bubble it interrupted.
            setTurns((prev) => applyAskError(prev, askErrorMessage(err)))
            setLoading(false)
          },
        },
      )
    },
    [loading, projectId, threadId, turns, loadThreads],
  )

  useEffect(() => {
    if (!seed?.question.trim()) return
    void sendMessage(seed.question, seed.fileFocus)
    onSeedConsumed?.()
  }, [seed])

  useEffect(() => () => streamRef.current?.cancel(), [])

  const threadTotals = turns.reduce(
    (acc, t) => {
      if (t.role !== 'assistant') return acc
      acc.cost += t.costUsd ?? 0
      acc.input += t.inputTokens ?? 0
      acc.output += t.outputTokens ?? 0
      return acc
    },
    { cost: 0, input: 0, output: 0 },
  )

  if (fatalError) {
    return <ExploreUnderstandEmpty error={fatalError} onRetry={() => setFatalError(null)} />
  }

  // No threads yet: one line instead of a tall empty list beside the chat.
  const noThreads = !threadsLoading && threads.length === 0
  return (
    <WorkbenchSplit
      sidebarWidth="lg"
      sidebarLabel="Past chats"
      minHeightClass={noThreads ? '' : undefined}
      sidebar={noThreads ? (
        <div className="flex items-center justify-between gap-2 px-1 py-1" data-testid="explore-threads-empty">
          <span className="text-xs text-fg-secondary">
            <span className="font-semibold">Threads</span> · No past chats yet.
          </span>
          {mayChange && turns.length > 0 && (
            <Btn kind="save" glyph="plus" size="sm" variant="ghost" onClick={startNewThread} disabled={loading}>
              New
            </Btn>
          )}
        </div>
      ) : (
        <ChatThreadList
          header={
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-fg-secondary font-semibold">Threads</span>
              {mayChange && (
                <Btn kind="save" glyph="plus" size="sm" variant="ghost" onClick={startNewThread} disabled={loading}>
                  New
                </Btn>
              )}
            </div>
          }
        >
          {threadsLoading && threads.length === 0 && (
            <p className="text-xs text-fg-muted px-2 py-1">Loading…</p>
          )}
          {threads.map((t) =>
            renamingId === t.id ? (
              <form
                key={t.id}
                className="flex items-center gap-1 rounded-sm border border-edge-subtle bg-surface-overlay p-1"
                onSubmit={(e) => {
                  e.preventDefault()
                  void saveThreadRename(t.id)
                }}
              >
                <input
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  className="flex-1 min-w-0 text-xs rounded border border-edge-subtle bg-surface-raised px-1.5 py-1 text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40"
                  maxLength={200}
                />
                <button
                  type="submit"
                  aria-label="Save title"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-ok hover:bg-ok/10"
                >
                  <IconCheck size={14} />
                </button>
                <button
                  type="button"
                  aria-label="Cancel rename"
                  onClick={() => setRenamingId(null)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-fg-muted hover:bg-surface-overlay"
                >
                  <IconClose size={14} />
                </button>
              </form>
            ) : (
              <ChatThreadItem
                key={t.id}
                active={threadId === t.id}
                title={t.title ?? t.preview ?? 'Untitled chat'}
                meta={consoleDate(t.updated_at)}
                onClick={() => void loadThreadMessages(t.id)}
                actions={!mayChange ? undefined : (
                  <div className="absolute top-1 right-1 flex items-center gap-0.5 action-reveal opacity-100">
                    <Tooltip content="Rename thread">
                      <button
                        type="button"
                        aria-label="Rename thread"
                        onClick={(e) => {
                          e.stopPropagation()
                          setRenamingId(t.id)
                          setRenameDraft(t.title ?? t.preview ?? '')
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-fg-muted hover:text-fg hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                      >
                        <IconEdit size={13} />
                      </button>
                    </Tooltip>
                    <Tooltip content="Delete thread">
                      <button
                        type="button"
                        aria-label="Delete thread"
                        onClick={(e) => {
                          e.stopPropagation()
                          setConfirmDeleteId(t.id)
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-fg-muted hover:text-danger hover:bg-danger/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40"
                      >
                        <IconClose size={13} />
                      </button>
                    </Tooltip>
                  </div>
                )}
              />
            ),
          )}
        </ChatThreadList>
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2.5">
        {turns.length === 0 && !mayChange && (
          <Card className="p-4 bg-surface-raised">
            <p className="text-sm text-fg-secondary">
              {noThreads ? 'Owners, admins and members can ask about this code. You have no past chats here.' : 'Pick a past chat to read it.'}
            </p>
          </Card>
        )}
        {turns.length === 0 && mayChange && (
          <Card className="p-4 space-y-3 bg-surface-raised">
            <p className="text-sm text-fg-secondary">
              Ask plain-English questions about your indexed repo. Answers cite real files and lines from the codebase index.
            </p>
            <p className="text-xs text-fg-muted">
              Requires an Anthropic or OpenAI key in{' '}
              <Link to="/settings?tab=byok" className="text-accent underline hover:no-underline">
                Settings → AI keys
              </Link>
              . Usage (model · tokens · cost) appears under each answer.
            </p>
            <div className="flex flex-wrap gap-2">
              {starters.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={loading}
                  onClick={() => void sendMessage(q)}
                  className="text-left text-2xs px-2.5 py-1.5 rounded-md border border-edge-subtle bg-surface-overlay hover:border-brand/40 hover:bg-brand/5 transition-opacity disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </Card>
        )}

        {turns.length > 0 && (
          <ChatScrollRegion scrollRef={listRef}>
            {turns.map((turn, i) => (
              <ChatTurnCard
                key={turn.id ?? `turn-${i}`}
                turn={turn}
                onCitationClick={onCitationClick}
              />
            ))}
          </ChatScrollRegion>
        )}

        {threadTotals.cost > 0 || threadTotals.input > 0 ? (
          <p className="text-2xs text-fg-secondary tabular-nums px-0.5">
            Thread total: {threadTotals.input.toLocaleString()} → {threadTotals.output.toLocaleString()} tok
            {threadTotals.cost > 0 ? ` · ${formatLlmCost(threadTotals.cost)}` : ''}
            {' · '}
            <Link to="/settings?tab=byok" className="text-info hover:underline">
              BYOK usage
            </Link>
          </p>
        ) : null}

        {/* EU AI Act Art. 50: always visible, before and with every answer. */}
        <AiPanelNotice className="text-xs text-fg-muted px-0.5" />
        {mayChange && <ChatComposer>
          <form
            className="flex gap-2 items-end"
            onSubmit={(e) => {
              e.preventDefault()
              void sendMessage(input)
            }}
          >
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about auth, API routes, tests…"
              rows={2}
              disabled={loading}
              className="flex-1 text-sm rounded-md border border-edge-subtle bg-surface-root px-3 py-2 text-fg placeholder:text-fg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/40 resize-none min-h-[44px]"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void sendMessage(input)
                }
              }}
            />
            <Btn kind="run" type="submit" size="sm" variant="primary" loading={loading} disabled={!input.trim()}>
              Ask
            </Btn>
          </form>
        </ChatComposer>}
      </div>
      {confirmDeleteId ? (
        <ConfirmDialog confirmKind="destructive"
          title="Delete this chat thread?"
          body="The questions and answers in it are removed. This cannot be undone."
          confirmLabel="Delete thread"
          tone="danger"
          loading={deleting}
          onCancel={() => setConfirmDeleteId(null)}
          onConfirm={() => deleteThread(confirmDeleteId)}
        />
      ) : null}
    </WorkbenchSplit>
  )
}

function ChatTurnCard({
  turn,
  onCitationClick,
}: {
  turn: ChatTurn
  onCitationClick?: (citation: CodebaseCitation) => void
}) {
  const [said, setSaid] = useState<'Copied' | 'Could not copy' | null>(null)
  const { resolved: theme } = useTheme()
  const isUser = turn.role === 'user'

  const copyContent = useCallback(async () => {
    const text = turn.content.trim()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setSaid('Copied')
    } catch {
      setSaid('Could not copy')
    }
    window.setTimeout(() => setSaid(null), 1500)
  }, [turn.content])

  const copyAction =
    !turn.streaming && turn.content.trim() ? (
      <Tooltip content={said ?? 'Copy message'}>
        <button
          type="button"
          aria-label={said ?? 'Copy message'}
          onClick={() => void copyContent()}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-fg-muted hover:text-fg hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          {said === 'Copied' ? <IconCheck size={14} className="text-ok" /> : <IconCopy size={14} />}
        </button>
      </Tooltip>
    ) : null

  const citations =
    turn.citations && turn.citations.length > 0 ? (
      <div className="border-t border-edge-subtle/70 px-3 py-2 flex flex-wrap gap-1.5 bg-surface-overlay">
        {turn.citations.map((c, ci) => {
          const label = c.line_start != null ? `${c.file_path}:${c.line_start}` : c.file_path
          return (
            <button
              key={`${label}-${ci}`}
              type="button"
              onClick={() => onCitationClick?.(c)}
              className="text-2xs px-1.5 py-px rounded bg-surface-raised hover:text-brand transition-opacity"
              title={c.symbol_name ?? c.file_path}
            >
              {label}
            </button>
          )
        })}
      </div>
    ) : null

  const telemetry =
    !isUser && !turn.streaming && hasTelemetry(turn) ? (
      <MessageTelemetryStrip turn={turn} />
    ) : null

  const footer = citations || telemetry ? <>{citations}{telemetry}</> : undefined

  return (
    <ChatTurnShell
      role={turn.role}
      streaming={turn.streaming}
      actions={copyAction}
      footer={footer}
    >
      {isUser ? (
        <p className="text-sm leading-relaxed text-fg whitespace-pre-wrap break-words">{turn.content}</p>
      ) : (
        <div {...(turn.content ? AI_ATTR : {})}>
          <SafeMarkdown
            className="prose-mushi prose-mushi-chat"
            parseIncompleteMarkdown={Boolean(turn.streaming)}
            shikiTheme={theme === 'light' ? ['github-light', 'github-light'] : ['github-dark', 'github-dark']}
          >
            {turn.content || (turn.streaming ? '…' : '')}
          </SafeMarkdown>
        </div>
      )}
      {turn.error ? (
        <p className="mt-1 text-xs text-danger" role="alert">
          {turn.error}
        </p>
      ) : null}
    </ChatTurnShell>
  )
}

function hasTelemetry(turn: ChatTurn): boolean {
  return Boolean(
    turn.model ||
      turn.latencyMs != null ||
      turn.inputTokens != null ||
      turn.outputTokens != null ||
      turn.costUsd != null,
  )
}

function MessageTelemetryStrip({ turn }: { turn: ChatTurn }) {
  const meta: string[] = []
  if (turn.latencyMs != null) meta.push(`${(turn.latencyMs / 1000).toFixed(1)}s`)
  if (turn.inputTokens != null && turn.outputTokens != null) {
    meta.push(`${turn.inputTokens.toLocaleString()} → ${turn.outputTokens.toLocaleString()} tok`)
  }
  if (turn.costUsd != null && turn.costUsd > 0) meta.push(formatLlmCost(turn.costUsd))
  if (turn.keySource === 'byok') meta.push('your key')

  return (
    <div className="border-t border-edge-subtle/70 px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs tabular-nums text-fg-secondary bg-surface-overlay">
      {turn.model ? <CodeChip maxWidthClass="max-w-56">{turn.model}</CodeChip> : null}
      {meta.length > 0 ? <span>{meta.join(' · ')}</span> : null}
      <Link
        to="/settings?tab=byok"
        className="text-info hover:underline font-sans normal-case tracking-normal"
        title="Manage your AI keys"
      >
        API keys ↗
      </Link>
    </div>
  )
}
