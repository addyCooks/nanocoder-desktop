---
"@nanocollective/nanocoder-desktop": patch
---

Keep a long thread working once it has 10,000 turns or tool calls. Every later tool update used to fail and cancel the turn, and a saved session that long failed to open when the desktop had no ledger for it yet. Later turns and tool calls now run and show as usual without a durable identity, so after a resume their outcome shows as unknown.
