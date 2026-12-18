---
"@nanocollective/nanocoder-desktop": patch
---

Let the browser address bar open a new address while a page is still loading. The go button was disabled and Enter did nothing until the load finished or was stopped, so a page that never finished loading blocked the address bar. The new address now replaces the load, and the load that was replaced no longer shows an error.

Keep keyboard focus on the tab selected after closing another page so that a second Delete closes the intended tab.
