---
"@nanocollective/nanocoder-desktop": patch
---

Make the main process more robust. Quitting during a turn now cancels it instead of waiting the full five seconds, and quitting after Nanocoder has exited sends it nothing. Ten minutes of stable running restores automatic crash recovery. A turn that ends withdraws any approval it left open. Agent runs left unfinished by a crash are marked interrupted. A failed rollback no longer hides a corrupt database from recovery. Listing threads no longer discards a pending mode choice.
