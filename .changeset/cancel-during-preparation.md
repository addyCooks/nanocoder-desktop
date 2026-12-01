---
"@nanocollective/nanocoder-desktop": patch
---

Cancelling a message while its thread is still being prepared no longer stops the project's Nanocoder process, and the unused session it created is deleted. The process is stopped only if the preparation has not finished 10 seconds after the cancel.
