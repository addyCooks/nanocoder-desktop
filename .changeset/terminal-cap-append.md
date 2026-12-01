---
"@nanocollective/nanocoder-desktop": patch
---

Keep appending terminal output once it passes the scrollback cap instead of repainting the whole buffer on every chunk, so long build or server logs no longer pin the CPU or throw a reader scrolled back to the end.
