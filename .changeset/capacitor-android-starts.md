---
"@mushi-mushi/capacitor": patch
---

Android: the plugin named a constant that did not exist, so an Android app with it could not be built; it is there now. Reports go out from the first second. Before, none left the phone until the app had been in the background once, while `report()` answered `accepted: true`, and the button, the shake and `showWidget()` did nothing. The type file, the README and the docs now say which five calls work only in the browser, and the README no longer says that the browser preview needs an `endpoint`.
