---
'@mushi-mushi/react-native': minor
---

React Native keeps offline reports in plain storage on the device until `react-native-quick-crypto` is installed. Hermes has no WebCrypto, so `expo-secure-store` alone never encrypted the queue, although the docs said it did. With both `expo-secure-store` and `react-native-quick-crypto` installed, the queue is encrypted with AES-GCM and a key kept in the keychain/keystore. When they are installed and encryption still fails, the report is not kept, and the sheet says it was not sent instead of "Queued for retry". Set `storage.secureStorage: false` to keep plain storage on purpose.
