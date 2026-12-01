---
"@nanocollective/nanocoder-desktop": patch
---

A thread that cannot be resumed after a Nanocoder crash no longer takes the project down with it. The process stays ready for other threads, and retry no longer repeats the failed resume.
