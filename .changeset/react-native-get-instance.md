---
"@mushi-mushi/react-native": minor
---

`MushiRN.getInstance()` gives code outside React components, such as an auth listener or a navigation handler, the same SDK that `useMushi()` returns. It is `null` while no `MushiProvider` is mounted.
