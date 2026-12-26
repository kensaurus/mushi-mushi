/**
 * FILE: apps/admin/src/components/research/types.ts
 * PURPOSE: Shared shapes for the Research page and subcomponents.
 */

export interface Snippet {
  id: string
  url: string
  title: string | null
  snippet: string | null
  attached_to_report_id: string | null
}

export interface SessionRow {
  id: string
  query: string
  mode: 'search' | 'scrape'
  result_count: number
  created_at: string
}

export interface SearchResponse {
  sessionId: string
  createdAt: string
  query: string
  results: Snippet[]
}
