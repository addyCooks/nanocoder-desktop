---
"@nanocollective/nanocoder-desktop": patch
---

Show the error for an address that is not valid even after the browser refused an earlier one. The old notice, for example "example.com is a public site", stayed on screen in place of the error, and came back after it was dismissed and another address was entered, still offering to open the address the user had moved on from. An address that is not valid now clears the earlier refusal.
