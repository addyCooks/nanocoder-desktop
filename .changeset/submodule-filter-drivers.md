---
"@nanocollective/nanocoder-desktop": patch
---

Stop the review from running commands configured inside a submodule. Git status and diff no longer look inside a submodule's work tree, where filter drivers and text conversion commands from the submodule's own config were not switched off. A submodule now shows in the review only when it moves to another commit.
