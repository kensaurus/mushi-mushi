---
'@mushi-mushi/cli': minor
---

`mushi releases deploys` says what is live (the newest deploy that worked, by its version or commit), lists the fixes merged but not live yet, then each deploy of the last 30 days, OK or failed, with its PR and the fixes it carried (Live or Confirmed, each with its report id). A version a bug report carried is printed apart, as "Seen in a bug report". `--limit` sets how many deploys to print; `--json` prints the API's answer.
