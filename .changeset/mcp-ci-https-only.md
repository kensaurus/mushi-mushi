---
'@mushi-mushi/mcp-ci': minor
---

The Action now refuses an `api-endpoint` that is plain `http://` to another machine, before any request, because the API key would travel unencrypted. Use an `https://` endpoint; plain `http://` still works for the runner itself (`localhost`, `127.0.0.1`, `[::1]`). For a private-network address (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `*.local`, `host.docker.internal`) set `MUSHI_ALLOW_INSECURE_HTTP=1` in the job's `env`; the Action then warns instead of refusing. A public host over plain `http://` is always refused.
