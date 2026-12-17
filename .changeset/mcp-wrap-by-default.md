---
'@mushi-mushi/mcp': minor
---

Every tool's text result is now wrapped in the `<mushi-data>` data delimiters by default, on the stdio and the hosted server. Only tools whose result is Mushi Mushi's own text (`use_mushi`, `find_tools`, `enable_toolset`, the docs tools, `check_sdk_version`), the ChatGPT connector's `search` and `fetch`, and the skill-pipeline tools (whose report part is already marked) are left plain; `UNWRAPPED_TOOLS` in the catalog says why for each. `structuredContent` is unchanged. Signed download or upload links stay whole only in the URL fields the API fills, and only on the deployment's own storage; the same link in report text is cut. A self-host whose storage has its own https domain sets `MUSHI_STORAGE_ORIGIN`, or its screenshot links are cut. A client that parsed a tool's text as JSON should read `structuredContent`, or the JSON inside `<content>`. Resources follow the same rule: `resources/read` text is wrapped too (`mimeType: text/plain`) unless `UNWRAPPED_RESOURCES` lists the resource, and none does today.

`search_reports` takes a `projectId` and declares its real output schema (`reportId`, `similarity`, `description`, `category`, `createdAt`, `reportGroupId`).
