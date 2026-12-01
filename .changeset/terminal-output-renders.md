---
"@nanocollective/nanocoder-desktop": patch
---

Stop terminal output from re-rendering the whole app. A running process such as a dev server re-rendered the conversation and thread list on every chunk of output, even with the terminal closed. Now only the terminal panel updates with its output.
