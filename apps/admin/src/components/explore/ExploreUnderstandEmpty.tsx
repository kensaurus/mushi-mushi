import { Btn, Card } from '../ui'
import type { CodebaseUnderstandError } from './exploreUnderstandTypes'

interface Props {
  error: CodebaseUnderstandError
  onRetry?: () => void
  /** False for a viewer: they read what is missing, without the way to set it up. */
  mayChange?: boolean
}

export function ExploreUnderstandEmpty({ error, onRetry, mayChange = true }: Props) {
  const isIndex = error.code === 'INDEX_DISABLED'
  const isKey = error.code === 'NO_LLM_KEY'
  const isForbidden = error.code === 'FORBIDDEN'

  return (
    <Card className="p-4 space-y-3 border-dashed">
      <p className="text-sm font-medium text-fg">
        {isForbidden
          ? 'No access to this project'
          : isIndex
            ? 'This app\'s code is not read'
            : isKey
              ? mayChange ? 'Add an LLM key to use this feature' : 'This needs an LLM key'
              : 'Could not load'}
      </p>
      {/* The server's words for a missing index or key ask to turn it on. */}
      {!mayChange && (isIndex || isKey) ? null : (
        <p className="text-xs text-fg-muted">
          {isForbidden
            ? 'Your account is not a member of this app. Pick a different app at the top or ask an admin for access.'
            : error.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {isForbidden && (
          <Btn kind="open" to="/projects" size="sm" variant="primary">
              See your apps
            </Btn>
        )}
        {mayChange && isIndex && (
          <>
            <Btn kind="open" to="/connect" size="sm" variant="primary">
                Connect &amp; enable index
              </Btn>
            <Btn kind="open" to="/settings" size="sm" variant="ghost">
                Indexing settings
              </Btn>
          </>
        )}
        {mayChange && isKey && (
          <Btn kind="open" to="/settings?tab=byok" size="sm" variant="primary">
              Settings → AI keys
            </Btn>
        )}
        {onRetry && !isForbidden && (
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={onRetry}>
            Retry
          </Btn>
        )}
      </div>
    </Card>
  )
}
