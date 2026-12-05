---
'@mushi-mushi/cli': minor
---

Local workers check a website's signed-in pages for Screens ("Check signed-in pages" in the console). The daemon offers `screens_web`, runs `mushi-ux capture` with the claim's test account on stdin only (no Mushi key in that step), then uploads the pages into the claimed run with `mushi-ux upload --platform web --source playwright`.
