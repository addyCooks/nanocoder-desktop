---
"@nanocollective/nanocoder-desktop": patch
---

Trust a new folder with what Nanocoder itself reports. With Nanocoder 1.32.0 or later, the trust prompt shows Nanocoder's own summary of what the folder will run, and trusting saves exactly the version of the folder you were shown. If the folder changes while the prompt is open, it is not trusted and you are asked again. Saving trust no longer starts Nanocoder in the folder, so nothing the project defines runs before you say yes. Older builds keep the previous trust launch.
