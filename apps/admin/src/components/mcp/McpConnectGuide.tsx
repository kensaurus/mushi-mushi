/**
 * In the page's help panel: what the two key kinds allow, the setup steps,
 * and how many tools an editor gets. Scope names stay under Developer details.
 */

import { Link } from 'react-router-dom'
import { FeatureExplainPanel } from '../FeatureExplainPanel'
import {
  MCP_EXPLAINER_SUMMARY,
  MCP_SCOPE_DEFINITIONS,
  MCP_SETUP_STEPS,
} from '../../lib/mcpExplainer'
import { mcpToolCountLine } from '../../lib/mcpPageHelpers'
import { HelpNote } from '../ui/HelpNote'

interface Props {
  toolCount?: number
  coreToolCount?: number
}

export function McpConnectGuide({ toolCount = 0, coreToolCount = 0 }: Props) {
  const tools = mcpToolCountLine({ toolCount, coreToolCount })
  return (
    <FeatureExplainPanel
      title="What your editor's agent can do, and how to connect it"
      summary={MCP_EXPLAINER_SUMMARY}
      category="workflow"
    >
      <div className="space-y-2">
        {MCP_SCOPE_DEFINITIONS.map((scope) => (
          <div key={scope.id} className="space-y-1 border-t border-edge-subtle py-2">
            <p className="text-xs font-semibold text-fg">{scope.label}</p>
            <p className="text-xs text-fg-secondary">{scope.plain}</p>
            <p className="text-xs text-fg-secondary">
              <span className="font-medium text-fg-secondary">Can:</span>{' '}
              {scope.canDo.join(' · ')}
            </p>
            {scope.cannotDo.length > 0 && (
              <p className="text-xs text-fg-secondary">
                <span className="font-medium text-fg-secondary">Cannot:</span>{' '}
                {scope.cannotDo.join(' · ')}
              </p>
            )}
          </div>
        ))}
      </div>
      <ol className="list-decimal pl-4 space-y-0.5 text-xs text-fg-secondary">
        {MCP_SETUP_STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {tools && (
        <p className="text-xs text-fg-secondary" data-testid="mcp-guide-tool-count">
          Tools: {tools}. The Catalog tab lists them all.
        </p>
      )}
      <HelpNote>
        <Link to="/connect" className="text-accent-foreground hover:text-accent underline underline-offset-2 motion-safe:transition-opacity">
          Connect
        </Link>{' '}
        makes a key and adds it to your editor in one click. The key your app uses to send bug reports cannot talk to your editor.
      </HelpNote>
      <details className="text-xs text-fg-secondary" data-testid="mcp-guide-developer-details">
        <summary className="cursor-pointer select-none">Developer details</summary>
        <p className="mt-1">
          Key scopes: {MCP_SCOPE_DEFINITIONS.map((s) => `${s.label} = ${s.scopeName}`).join(', ')}. An app key for bug
          reports has report:write only.
        </p>
      </details>
    </FeatureExplainPanel>
  )
}
