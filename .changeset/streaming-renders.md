---
"@nanocollective/nanocoder-desktop": patch
---

Stop a streaming reply from re-rendering the whole app. Every streamed update re-rendered the sidebar, thread list, header and every panel along with the conversation. Now only the conversation and the parts that read it follow the reply.
