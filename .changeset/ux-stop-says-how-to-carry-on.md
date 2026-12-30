---
"@mushi-mushi/ux": patch
---

Ctrl+C in `mushi-ux run` ends the run at once, also while a page loads or a review runs, and an edit nobody reviewed is taken back. It ends with one line that says how to carry on, and with exit code 130. Before, the browser's own Ctrl+C handling could end the program first: the console then said "Running" for good.
