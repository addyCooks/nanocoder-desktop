---
"@nanocollective/nanocoder-desktop": patch
---

Terminal output no longer re-renders the whole window. The terminal keeps its own state and only its panel follows it, so a command that prints a lot leaves the conversation, rails and dialogs alone. In a run that printed 400 lines, each update re-rendered about 21 components instead of about 116.
