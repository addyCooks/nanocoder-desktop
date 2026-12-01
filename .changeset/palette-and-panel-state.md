---
"@nanocollective/nanocoder-desktop": patch
---

Keep the command palette from opening over a question from Nanocoder, and send Cmd/Ctrl+K typed in the terminal to the shell. Opening or closing the side panel while the app is still starting is no longer undone by the saved panel state, and panel changes are still saved when that state cannot be read.
