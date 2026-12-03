/**
 * FILE: packages/server/supabase/functions/_shared/mcp-server-card-response.ts
 * PURPOSE: The `/.well-known/mcp/server-card.json` response the mcp function
 *          serves. `api` forwards its own well-known path here
 *          (api/routes/discovery.ts), so both URLs return this one response.
 *
 * The oauth2 block names the MCP URL the request came in on: the public base
 * behind CloudFront (MCP_PUBLIC_BASE_URL) for a request that came through the
 * proxy, otherwise the Supabase function URL (mcp-oauth-metadata.ts).
 */

import { buildMcpServerCard, MCP_SERVER_CARD_HEADERS } from './mcp-server-card.ts'
import { mcpOAuthIssuer, mcpProtectedResourceMetadataUrl } from './mcp-oauth-metadata.ts'

export function mcpServerCardResponse(req: Request, corsHeaders: Record<string, string>): Response {
  const url = new URL(req.url)
  const card = JSON.stringify(
    buildMcpServerCard({
      authorizationServer: mcpOAuthIssuer(url, req.headers),
      resourceMetadata: mcpProtectedResourceMetadataUrl(url, req.headers),
    }),
    null,
    2,
  )
  // HEAD gets the body too: Smithery's publisher scan reads discovery with HEAD.
  return new Response(card, { status: 200, headers: { ...MCP_SERVER_CARD_HEADERS, ...corsHeaders } })
}
