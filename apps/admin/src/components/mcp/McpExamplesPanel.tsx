import { CopyButton } from '../ui'
import { ListRow, ListRows } from '../ui/page-layout'
import { MCP_USE_CASES } from '../../lib/mcpPageHelpers'

/** One row an example: what to ask, the tools it calls, and Copy, as on Summary. */
export function McpExamplesPanel() {
  return (
    <ListRows aria-label="Agent examples" data-testid="mcp-use-cases">
      {MCP_USE_CASES.map((uc) => (
        <ListRow
          key={uc.title}
          title={<span title={uc.ask}>&ldquo;{uc.ask}&rdquo;</span>}
          sub={uc.title}
          meta={<code className="sm:text-right">{uc.calls.join(', ')}</code>}
          actions={<CopyButton value={uc.ask} label={`Copy "${uc.ask}"`} />}
        />
      ))}
    </ListRows>
  )
}
