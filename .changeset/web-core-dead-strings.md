---
"@mushi-mushi/web": patch
---

The core bundle is 470 B smaller (gzipped) and back under its 96 kB budget. Seven built-in locale strings the widget never shows are gone from all five languages: `widget.title`, `widget.submit`, `widget.submitted`, `widget.error`, `step3.elementButton`, `assistant.hubDescription` and `flows.featureRequest.label`. Their keys stay in `MushiLocale`, now optional and `@deprecated`, so code that sets or reads them still compiles; `getLocale()` (from `@mushi-mushi/web/i18n`) no longer returns these strings. The widget looks and behaves the same.
