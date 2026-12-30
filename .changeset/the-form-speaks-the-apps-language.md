---
"@mushi-mushi/react-native": minor
---

The report form, "Your reports" and the update notice now speak the person's language: English, Japanese, Thai, Spanish or Chinese. On phones they were always in English. New option `widget.locale`: pass your app's own language, for example `widget={{ locale: 'th' }}`. Without it the widget follows the phone. The default caption under the screenshot is translated too, and a report now carries the phone's real language, which was `en` for everyone on React Native's new architecture.
