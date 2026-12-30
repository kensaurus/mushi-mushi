---
'@mushi-mushi/core': patch
'@mushi-mushi/web': patch
'@mushi-mushi/react-native': patch
---

Signing somebody in no longer asks Mushi Mushi whether they have reports. The SDK asks for news only on a device that has sent a report, or where the person opened "Your reports" and one was listed. After a sign-out or on a new device, a notice about an answer appears only once they have opened that list.

The signed identity from `identifyWithToken()` no longer travels with every call. It goes with reports, the person's own reports, rewards, the assistant, and the start and pages of a counted visit. The token needs only `sub` and `exp`; `email` and `name` are optional.
