---
"@nanocollective/nanocoder-desktop": patch
---

Stop file tree and review changes from re-rendering the whole app. Listing, expanding or previewing a file, or a refresh of the changes, re-rendered the conversation, thread list and every panel. Now only the files and review panels follow their own state.
