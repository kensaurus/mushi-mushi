import { PAGE_FLOW_LINKS, resolveFlowPath, type PageFlowLink } from '../../lib/pageLinks';

/**
 * The pages related to this one, for the help panel (owner 2026-12-06: one place for page help;
 * the "Related:" row under every page's content is gone). The page's own route is left out.
 */
export function relatedPageLinks(relatedLinks: PageFlowLink[] | undefined, flowPath: string | undefined, pathname: string): PageFlowLink[] {
  const routeKey = resolveFlowPath(flowPath ?? pathname)
  return (relatedLinks ?? PAGE_FLOW_LINKS[routeKey] ?? []).filter((l) => l.to.split('#')[0] !== pathname)
}

