---
'mushi-mushi': patch
---

`mushi-mushi/eslint` ships its rules once: the `import` entry loads the CommonJS build instead of carrying a second copy, so the package is about 60 kB smaller unpacked. Both `import mushi from 'mushi-mushi/eslint'` and `require('mushi-mushi/eslint')` work as before.
