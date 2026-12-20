{{/*
FILE: _helpers.tpl
PURPOSE: Shared helpers for the chart.

mushi.migrationShards: the sorted list of migration shard keys, one per
ten days (the first 7 digits of each migration's timestamp: YYYYMM and the
tens of the day), as a comma-separated string. One per month until 2026-12,
when December alone passed the limit. A single ConfigMap is capped at 1 MiB by the
Kubernetes API, and the full migration set passed that in 2026, so
configmap-migrations.yaml writes one ConfigMap per shard and job-migrate.yaml
mounts them all into one directory. Both templates call this helper so the
two lists can never disagree.
*/}}
{{- define "mushi.migrationShards" -}}
{{- $shards := dict -}}
{{- range $path, $_ := .Files.Glob "migrations/*.sql" -}}
{{- $_ := set $shards (substr 0 7 (base $path)) true -}}
{{- end -}}
{{- keys $shards | sortAlpha | join "," -}}
{{- end -}}
