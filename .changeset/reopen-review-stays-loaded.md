---
"@nanocollective/nanocoder-desktop": patch
---

Keep the files and review panels working when you switch back to a project. While the project was reopening, the panels could ask for its files during the moment it was marked untrusted, show "Trust and open the project before browsing its files", and never ask again. The panels now wait until the project has finished opening.
