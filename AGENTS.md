# AGENTS.md

Guidance for coding agents, and anyone else, working in this repository. Keep it current: a pull request that changes the structure, commands or conventions below updates this file too.

## Project Overview

Nanocoder Desktop is an Electron desktop workspace around [Nanocoder](https://github.com/Nano-Collective/nanocoder). It drives Nanocoder over the Agent Client Protocol (`nanocoder --acp`) and adds no agent of its own: Nanocoder owns models, prompts, tools, approvals and chat history.

The project is pre-v0.1. The plan lives in [`planning/`](planning/index.md): start at `planning/index.md`, and see `planning/roadmap.md` for the current phase. How the app looks is in [`DESIGN.md`](DESIGN.md).

## Architecture

| Layer | Folder | Rule |
|---|---|---|
| Main process | `source/main/` | The only privileged code: windows, the `app://` protocol, session lock-down, IPC handlers, finding and launching Nanocoder |
| Preload | `source/preload/` | Sandboxed, built as CommonJS. Exposes typed functions as `window.desktop`, never `ipcRenderer` |
| Renderer | `source/renderer/` | React, sandboxed, no Node. Receives data, never a capability |
| Shared | `source/shared/` | IPC channel names, error codes, result and data types |

Details are in [`planning/architecture.md`](planning/architecture.md); the security rules are in [`planning/security.md`](planning/security.md).

## Key Files

Directories first, then the few files whose role is not clear from their name. Each area's details, limits and requirement IDs are in its file in [`planning/`](planning/index.md).

| Path | Purpose |
|---|---|
| `source/main/index.ts`, `lifecycle.ts`, `security.ts` | App entry and window rules: profile lock, `app://` protocol, CSP, sandbox, navigation; ready-gated windows and shutdown order; origin checks and renderer file resolution |
| `source/main/paths.ts` | The one realpath canonicalisation and containment check every path goes through |
| `source/main/ipc/` | `handle-request.ts` is the sender check, `zod` validation and result shape for every handler; one file per area registers its handlers; `clipboard.ts` is write-only |
| `source/main/store/` | `userData/desktop.sqlite` through a replaceable driver (`DEC-04`): integrity check and quarantine, numbered transactional `migrations/` with a backup first, metadata-only repositories and validated settings |
| `source/main/projects/` | Project selection and relocation, read-only trust summaries and native consent |
| `source/main/nanocoder/` | Finding, launching and supervising `nanocoder --acp`: runtime lookup, launch, ACP client, capabilities and version policy, trust, permissions, stream normalisation, stderr ring and diagnostics |
| `source/main/nanocoder/runtime.ts` | Finds Nanocoder and Node.js by absolute path: the bundled ones when packaged, the override variables first, `PATH` only in development; refuses either inside the project |
| `source/main/nanocoder/protocol-stream.ts` | Reads stdout as ACP only; any other line ends the connection |
| `source/main/nanocoder/permissions.ts` | Holds each permission request for the user; only an option Nanocoder offered counts (`ACP-10`) |
| `source/main/nanocoder/disabled-tools.ts` | Asks Nanocoder to turn its own `browser` tool off and refuses a session whose echo does not confirm it (`DEC-48`) |
| `source/main/nanocoder/conformance/` | One recorded `initialize` answer per supported Nanocoder version, checked by `conformance.acp.ts` (`DEC-51`) |
| `source/main/nanocoder/fixtures/` | A fake `nanocoder --acp`, a scripted model provider, a fake clock and the setup shared by `*.acp.ts` tests |
| `source/main/controls/` | Model and mode controls, and the cancel-by-default yolo consent |
| `native/Dictation.swift`, `source/main/ipc/dictation.ts` | Local English dictation on macOS 26 or later. The macOS build uses Swift and the macOS 26 SDK or newer. |
| `source/main/composer/` | Holds draft stashes, cited passages and one follow-up per running thread in bounded memory. All survive renderer reload and are discarded on full quit. A queued follow-up becomes held for explicit send on reload. |
| `source/main/threads/` | Threads over Nanocoder sessions: `thread-service.ts` owns them; replay and live mapping, history observation, session discovery, retention, Undo, project activity and project operation leases |
| `source/main/files/` | `safe-path.ts` is the one relative-path validator and `limits.ts` every bound; lazy listings, search, previews, watching, editor handoff, `fs/read_text_file` answers and prompt attachments |
| `source/main/git/` | `run.ts` is the only place Git starts (read-only background commands and separate confirmed local actions in `actions.ts`, hardened flags, scrubbed environment); status, diffs, review, turn tracking and the agent changes view |
| `source/main/terminal/` | PTY in an isolated utility process with bounded memory-only output; `agent-command.ts` is a passive display of the agent's last command |
| `source/main/browser/` | The browser view: a sandboxed `WebContentsView` per browser tab in the project profile partition with no preload; `origin.ts` is the one origin policy, `external.ts` the only door to `shell.openExternal`, `agent-policy.ts` and `site-access.ts` the agent's rules |
| `source/main/browser-control/` | The browser tool server for Nanocoder sessions on `127.0.0.1` with a per-session secret (`DEC-47`), and the broker that runs fixed page scripts and real input |
| `source/main/exit-guard.ts`, `exit-prompt.ts`, `activity-notifier.ts` | The question before quitting with an unfinished turn, and the generic operating system notification |
| `source/preload/index.ts` | The `window.desktop` bridge |
| `source/shared/` | IPC channels, error codes, result and data types, and the few strict schemas both sides share |
| `source/renderer/` | The React UI: `app.tsx` and `app-shell.tsx` compose it; `*-controller.ts` and `use-*.ts` hold scoped state with stale-result guards; components take plain props |
| `source/renderer/workbench.tsx`, `workbench-tabs.ts` | Project tools, editor and side chat tabs, with a shared new tab launcher and a bounded tab list |
| `source/renderer/use-local-tasks.ts`, `task-centre.tsx` | Session-only plan scheduling, notes and project activity inbox (`DEC-58`) |
| `source/renderer/turn-rail.tsx`, `turn-activity.tsx` | Prompt navigation, session bookmarks and live progress from transcript events |
| `source/renderer/compare-runs.tsx` | Explicit normal-mode runs across two trusted worktrees |
| `source/renderer/image-markup.tsx`, `image-edits.ts`, `image-canvas.ts` | Draft image editing, pixel operations and local export for both chats and browser captures |
| `source/renderer/provider-wizard.tsx`, `source/shared/provider-setup.ts` | Provider setup from Nanocoder templates with typed requests, confirmed discovery and saving |
| `source/renderer/transcript.ts`, `stream-batcher.ts` | Ordered immutable transcript patches and 16ms render batching |
| `source/renderer/code-editor.ts`, `terminal-styles.ts` | CodeMirror in a shadow root, and xterm styles as adopted sheets, so both work under the strict style policy |
| `source/renderer/styles/` | Stylesheets; `tokens.css` is generated from `DESIGN.md` by `scripts/generate-design-tokens.mjs`, never edited |
| `e2e/` | Playwright tests against the built app; `e2e/qa/` holds the launcher, harnesses and accessibility and contrast checks |
| `e2e/qa/electron.ts`, `e2e/qa/launch.ts` | The only way tests start Electron (temporary profile, hidden), and the QA launcher with fake Nanocoder |
| `scripts/` | Build, packaging and release scripts, with their logic in `scripts/lib/` beside AVA specs |
| `scripts/lib/supply-chain.mjs` | The `SEC-18` checks on workflows, pins and install policy, run in `pnpm test:ava` |
| `scripts/prepare-runtime.mjs`, `scripts/nanocoder-bundle.json`, `scripts/node-sidecar.json`, `bundle/nanocoder/` | The pinned Node.js and Nanocoder the app ships, with their checksums and lock |
| `scripts/smoke-packaged.mjs`, `scripts/smoke-installer.mjs`, `scripts/lib/fuses.mjs` | The packaged app's fuse policy and smoke test, and the installer round trip (`SEC-19`) |
| `THIRD-PARTY-NOTICES.txt` | Generated by `pnpm notices:generate` from the bundled packages, never edited by hand |
| `electron.vite.config.ts`, `electron-builder.yml`, `build/` | Build, packaging and the app icons |
| `.github/workflows/` | `pr-checks.yml` calls the shared Nano Collective checks and `desktop-checks.yml` adds the local ones; `release-prepare.yml` opens the Version Packages pull request and `release.yml` builds and publishes (`REL-09`), with a release gate that leaves out the audit; `audit.yml` runs the audit on `main`, daily and on demand, and opens or comments on one tracking issue when it fails; `nc-review.yml` reads this file as its architecture document |

## Development Commands

```bash
pnpm install
pnpm dev               # run the app, rebuilding on change
pnpm qa:launch         # launch the already-built app with fake Nanocoder and localhost CDP on 9333
pnpm test:all          # the gate: test:release, then test:audit
pnpm test:release      # format, types, lint, unit tests, Knip (the release gate, without the audit)
pnpm test:ava          # unit tests
pnpm test:e2e          # build, then Playwright (use xvfb-run on headless Linux)
pnpm test:acp          # ACP integration tests (*.acp.ts), needs NANOCODER_CLI
pnpm prepare:runtime   # stage the pinned Node and Nanocoder into .cache/runtime (package and package:dir run it)
pnpm notices:generate # regenerate THIRD-PARTY-NOTICES.txt after the bundled packages change (CI fails when it is stale)
pnpm notices:check    # the same check CI runs
pnpm check:bundle-age  # report bundled dependency versions younger than the seven day age gate (run when the bundle lock changes)
pnpm package:dir       # unpacked app for this platform in release/
node scripts/smoke-packaged.mjs  # check the packaged app's fuses, start it and run a turn with its bundled runtime
node scripts/smoke-installer.mjs  # install this platform's installer, launch the installed app, uninstall it (changes the machine; for CI)
pnpm fetch:node        # download the pinned Node sidecar into .cache/, checked against its pinned SHA-256
pnpm measure:runtime   # Phase G.6: startup and memory under Electron's Node mode and the sidecar (needs NANOCODER_CLI)
pnpm measure:project   # Phase 4.8: time the file and Git services on a large repository (--repo PATH, --resume needs NANOCODER_CLI)
pnpm format            # apply Biome formatting
pnpm tokens:generate   # regenerate committed CSS variables from DESIGN.md
pnpm changeset         # add a changeset for a user-facing change
```

`NANOCODER_DESKTOP_CLI` and `NANOCODER_DESKTOP_NODE` point the app at a specific Nanocoder `dist/cli.js` and Node.js runtime (absolute paths).

## Security Rules

These hold in every change:

- Renderers stay sandboxed with context isolation and no Node. The preload exposes typed functions only.
- Every IPC handler goes through `registerHandler`, with a `zod` `strictObject` schema. It returns an `IpcResult`; throw `IpcFailure` for a specific error code.
- The shipped build has `runAsNode`, `nodeOptions` and `nodeCliInspect` off, and the packaged smoke test fails if any is on or if the app honours `ELECTRON_RUN_AS_NODE` or `NODE_OPTIONS`. End-to-end tests drive an unpacked Electron, where those fuses stay on for Playwright (`SEC-19`).
- Processes start from an absolute path with an argument array and `shell: false`. No `PATH` lookup at launch, and never a binary from the project's own folder. A packaged app runs the Node and Nanocoder it ships and never searches `PATH`, unless the user sets `NANOCODER_DESKTOP_CLI` or `NANOCODER_DESKTOP_NODE`.
- Nanocoder's stdout carries ACP only: a line that is not a JSON-RPC frame ends the connection. Its stderr is redacted into a bounded in-memory ring, and only Nanocoder's own `[nanocoder]` message reaches the UI.
- Nanocoder's directory trust is recorded only by the trust launch right after the user confirms (`DEC-30`). No `--trust-directory`, no `NANOCODER_TRUST_DIRECTORY` on any other launch, and an inherited one is dropped.
- Permission requests are answered only by the user, from the main process: the renderer sends a request id and an option id, and both are checked against what Nanocoder offered. With no handler, a request is answered as cancelled, never allowed (`ACP-10`).
- While Nanocoder's own browser is off in settings (the default), every new and resumed session on Nanocoder 1.32.0 or later asks Nanocoder to turn its `browser` tool off, and a session whose echo does not name it is refused (`DEC-48`).
- Every Nanocoder session gets its mode with `session/set_mode` before its first prompt, checked against `availableModes`. A thread takes no prompt until that succeeds, and `yolo` is never restored (`DEC-31`).
- Sensitive browser actions by the agent are approved only by the user, with a card in the chat whose turn asked; agent control of public sites needs the setting, `normal` mode and the user's answer for that site (`DEC-15`, `DEC-50`).
- The desktop's browser tool server listens on `127.0.0.1` only, refuses any request that carries an `Origin` header, and accepts only a live secret issued for one session of one project. The secret travels in that session's ACP request, never in the environment, and is revoked when the session ends (`DEC-47`).
- Main routes `Cmd/Ctrl+F6` from the active project's focused native browser view as a one-way focus event to the workspace. Main chooses the view from its own state. Browser IPC rejects request fields for arbitrary keys or `webContents` IDs (`DEC-53`, `BRW-01`, `SEC-02`).
- Paths are canonicalised and checked to stay inside their root before use.
- Chat messages, file contents, tool results and secrets are never written to disk or logs. Redacted stderr stays in memory unless the user reviews that exact captured snapshot in main and chooses an export destination.
- The app renderer loads nothing remote and keeps its strict Content Security Policy.

## Code Style Guidelines

- Biome formats and lints (tabs, single quotes, 80 columns). Run `pnpm format`.
- Text files check out with LF on every platform (`.gitattributes`); parsers still accept CRLF input.
- Strict TypeScript. Import from `source/` through the `@/` alias.
- Comments are rare: one line, only where the reason is not obvious.
- Docs and UI text follow the [Brand Guidelines](https://docs.nanocollective.org/collective/organisation/brand): British spelling, no em dashes in docs, no marketing language.
- Ownership is the Nano Collective core team; docs name no individual owner.

## Testing

- Logic and security code (store, supervisor, trust, IPC, permissions, events, transcript) is test first: write one small failing test for the next behaviour from its requirement ID, see it fail for the right reason, write just enough code to pass, then refactor with the tests green.
- A bug fix starts with a test that shows the bug and fails.
- Pure layout and styling may be tested after, with e2e tests, screenshots and accessibility checks.
- Unit tests are AVA `.spec.ts` files beside the code, run in plain Node. Keep logic in modules that do not import Electron, so it can be tested.
- A security rule needs a test that proves the refusal, not only the happy path.
- For changes to workspace shortcuts or the region focus route, follow the [manual keyboard and screen-reader procedure](planning/screen-reader-protocol.md#workspace-shortcuts-and-region-focus) and record its results in the pull request (`A11Y-01` to `A11Y-03`).
- Tests never sleep for a fixed time; they wait for an event.
- On CI a failed end-to-end test is retried once. A pass on the retry is still reported as flaky, in the list output and as an annotation on the run, so fix the race instead of leaning on the retry.
- End-to-end tests live in `e2e/`. ACP integration tests are `*.acp.ts`; they keep Nanocoder's config in a temporary folder, use a scripted model provider (no API key) and need a Nanocoder build with the ACP trust check.
- Every end-to-end and QA launch uses `e2e/qa/electron.ts` and a temporary `--user-data-dir`. Routine tests stay hidden and never take native focus or show a macOS Dock icon. The development-only `--nanocoder-e2e-hidden` switch is ignored by packaged apps. For hidden development Linux/Windows runs only, `e2e/qa/hidden-frame-sink.ts` consumes a 1×1 CDP screencast to avoid Chromium's undrawn-frame throttle; frames are immediately acknowledged and discarded in memory, never logged or saved, and capture stops before app close. macOS uses no frame sink. Product scheduling is unchanged. Hidden runs also skip the question before quitting with an unfinished turn and every operating system notification; set `NANOCODER_E2E_EXIT_PROMPT=1` only for a test of that question. CDP emulates page activation only; DOM focus, `:focus-visible`, keyboard input and focus-return assertions remain real. Use `NANOCODER_E2E_VISIBLE=1 pnpm test:e2e` or `NANOCODER_E2E_VISIBLE=1 pnpm qa:launch` only for deliberate native-focus or screen-reader QA.
- Coverage stays at or above 80% of lines.
- UI tokens are generated, not edited by hand. The root `data-theme="light"` switches to light; dark is the default. See `planning/ui-foundations.md` for theme, focus, reduced-motion and contrast QA.
- For visual QA, run `pnpm build`, then `pnpm qa:launch` and `agent-browser connect 9333`. The folder picker and trust dialog are stubbed only in the test launcher. Save fake-fixture screenshots and logs under `.qa/`, never real conversation content. Stop the printed launcher PID when finished. The launcher is type-checked by `tsconfig.e2e.json`, discovered by Knip through the package script and excluded from packaging.

## AI Coding Assistance Notes

- Before changing behaviour, read `planning/index.md`, the relevant file in `planning/features/` and `planning/decisions.md`. A change to a decision updates `planning/decisions.md` in the same pull request.
- Work one roadmap phase at a time and cite its requirement IDs (for example `ACP-01`).
- Commit messages follow the NC convention: `feat:`, `fix:`, `mod:`, `chore:`, `docs:`, lowercase, imperative, no trailing full stop.
- `DESIGN.md` belongs to the designer. Do not change its visual decisions.
- Run `pnpm test:all` before finishing.

## Repository

- GitHub: [Nano-Collective/nanocoder-desktop](https://github.com/Nano-Collective/nanocoder-desktop)
- Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md)
- Licence: MIT
