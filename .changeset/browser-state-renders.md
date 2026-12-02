---
"@nanocollective/nanocoder-desktop": patch
---

Stop browser page changes from re-rendering the whole app. Each navigation, title change or agent action in the in-app browser re-rendered the conversation, thread list and every panel. Now only the browser panel and the settings dialog follow the browser's state.
