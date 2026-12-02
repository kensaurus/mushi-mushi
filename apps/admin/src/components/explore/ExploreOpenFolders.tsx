/**
 * The folders open in the Explore graph, as one plain line in the toolbar
 * above the canvas (ADR 0081: no floating boxes over the map). Outermost
 * first; the cross closes a folder and everything inside it.
 */

interface Props {
  open: string[]
  onClose: (dir: string) => void
  onReset: () => void
}

export function ExploreOpenFolders({ open, onClose, onReset }: Props) {
  if (open.length === 0) return null
  const shown = open.slice(-4)
  const hidden = open.length - shown.length
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-fg-secondary" data-testid="explore-open-folders">
      <span className="text-fg-faint">Open</span>
      {hidden > 0 && <span className="tabular-nums text-fg-faint">+{hidden} more</span>}
      {shown.map((dir) => (
        <span key={dir} className="inline-flex min-w-0 items-center font-mono">
          <span className="max-w-[16rem] truncate" title={dir}>
            {dir}/
          </span>
          <button
            type="button"
            onClick={() => onClose(dir)}
            className="ml-0.5 rounded-sm px-1 text-fg-faint hover:bg-surface-overlay hover:text-fg"
            aria-label={`Close ${dir}`}
            title={`Close ${dir}/`}
          >
            ×
          </button>
        </span>
      ))}
      <button type="button" onClick={onReset} className="text-fg-muted underline hover:text-fg">
        Reset
      </button>
    </div>
  )
}
