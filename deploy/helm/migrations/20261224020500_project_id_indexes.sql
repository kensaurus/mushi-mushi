-- 20261224020500_project_id_indexes
--
-- An index on project_id for 15 tables that have none, or only partial ones
-- (graph_nodes), so deleting a project and reading by project do not scan
-- them. All of them are small: a plain build is short. Idempotent.
-- Rollback: drop index <table>_project_id_idx.

create index if not exists codebase_chat_messages_project_id_idx on public.codebase_chat_messages (project_id);
create index if not exists fix_attention_events_project_id_idx on public.fix_attention_events (project_id);
create index if not exists fix_merge_queue_project_id_idx on public.fix_merge_queue (project_id);
create index if not exists graph_nodes_project_id_idx on public.graph_nodes (project_id);
create index if not exists linear_oauth_states_project_id_idx on public.linear_oauth_states (project_id);
create index if not exists mcp_oauth_requests_project_id_idx on public.mcp_oauth_requests (project_id);
create index if not exists project_codebase_knowledge_graph_project_id_idx on public.project_codebase_knowledge_graph (project_id);
create index if not exists project_codebase_wiki_sources_project_id_idx on public.project_codebase_wiki_sources (project_id);
create index if not exists reporter_notifications_archive_project_id_idx on public.reporter_notifications_archive (project_id);
create index if not exists search_rank_history_project_id_idx on public.search_rank_history (project_id);
create index if not exists site_audit_findings_project_id_idx on public.site_audit_findings (project_id);
create index if not exists trace_deletions_project_id_idx on public.trace_deletions (project_id);
create index if not exists ux_iterations_project_id_idx on public.ux_iterations (project_id);
create index if not exists work_queue_project_id_idx on public.work_queue (project_id);
create index if not exists work_queue_archive_project_id_idx on public.work_queue_archive (project_id);
