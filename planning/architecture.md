# Architecture

The processes, trust boundaries, IPC contract, process policy, thread state machine and key sequences of Nanocoder Desktop.

- Status: Draft
- Last updated: 2026-11-09
- Drafted by: @akramcodez

## Scope

This file describes behaviour and structure. It builds on the [whitepaper's architecture][wp-arch] (Decided) and adds the detail a builder needs. Anything this file adds beyond the whitepaper is marked with its status. Visual design: see [`DESIGN.md`](../DESIGN.md).

## Process model

```mermaid
flowchart TB
    subgraph Electron["Electron desktop"]
        Renderer["Trusted React renderer (sandboxed)"]
        Preload["Typed preload API"]
        Main["Main process"]
        DB["SQLite metadata store"]
        Files["File service"]
        Git["Git service"]
        PTY["PTY service"]
        View["Browser WebContentsView (untrusted)"]
        Broker["Browser-control broker"]
        Supervisor["Nanocoder supervisor and ACP client"]
    end

    subgraph Nano["Nanocoder child (nanocoder --acp)"]
        ACP["ACP server"]
        Sessions["Session manager and session files"]
        Agent["Agent loop, tools, subagents"]
        MCP["MCP client"]
    end

    Renderer --> Preload --> Main
    Main --> DB
    Main --> Files
    Main --> Git
    Main --> PTY
    Main --> View
    Main --> Broker
    Main --> Supervisor
    Supervisor <-->|"ACP over stdio"| ACP
    ACP --> Sessions
    ACP --> Agent
    Agent --> MCP
    MCP -->|"Typed browser tool calls"| Broker
    Broker -->|"Bounded actions and observations"| View
```

| Component | Runs in | Trust | Responsibility |
|---|---|---|---|
| Main process | Electron main | Privileged | Owns windows, IPC handlers, every service below, and the database. The only place that touches the filesystem, Git, processes or the network on the desktop's behalf. |
| Trusted renderer | Sandboxed renderer process | Trusted code, untrusted input | Renders state and sends user intents. Has no Node, no filesystem access and no direct IPC beyond the preload API (`SEC-01`, `SEC-15`). |
| Typed preload | Preload script with context isolation | Bridge | Exposes one narrow, typed API object through `contextBridge`. Never exposes `ipcRenderer` itself (`SEC-02`). |
| File service | Main | Privileged | Canonicalises paths, lists directories lazily, runs bounded on-demand recursive path search (`files:search`), reads previews within limits, watches for changes, answers ACP `fs/read_text_file` (`FILE-`, `SEC-03`, `SEC-04`, `ACP-11`). |
| Git service | Main | Privileged | Runs the system `git` with argument arrays, parses NUL-delimited output, produces status and diffs (`GIT-`, `SEC-06`). |
| PTY service | Main, or a utility process (Suggestion (not discussed)) | Privileged | Hosts the single project terminal (`TERM-`). A native PTY module that crashes should not take the main process down, which is why a utility process is worth measuring. |
| Browser view | `WebContentsView` in its own renderer | Untrusted | Renders local previews and, when enabled, public pages. No Node, no preload, no desktop IPC, its own persistent partition (`BRW-01`, `SEC-12`). |
| Browser-control broker | Main | Privileged | Turns typed agent tool calls into bounded actions on the active browser view, enforces origin policy, asks the user for sensitive actions, labels observations as page data (`BRW-11` to `BRW-16`, `SEC-13`). |
| Nanocoder supervisor and ACP client | Main | Privileged | Resolves and launches the trusted Nanocoder runtime, owns the ACP connection, keeps the stderr ring, restarts on failure, routes session updates and permission requests to threads (`ACP-`). |
| SQLite store | Main | Privileged | Desktop metadata only (`DATA-`). |

### Why one ACP process per project

The whitepaper sets one supervised ACP process per project (Decided, [Process policy][wp-process]). Nanocoder's own behaviour confirms the choice: project configuration, MCP servers, custom tools and skills are read once, from the directory the agent process starts in ([Nanocoder ACP docs][nc-acp-req]). A process started in one project cannot serve another project's configuration, so the supervisor always starts Nanocoder with its working directory set to the canonical project root.

Each session still runs its tools in its own `cwd` ([nanocoder#1731][nc1731]), so threads started in a subdirectory of the project work inside one process.

## IPC contract principles

The renderer is trusted code that still handles untrusted input (repository file names, model output, page titles). The IPC surface is designed so that a compromised renderer gains as little as possible.

Decided principles (whitepaper: "sandbox renderers and validate every narrow IPC method", [Threat model][wp-threat]):

1. **Narrow.** One method per user intent, scoped by IDs the main process owns. `files.preview(projectId, relativePath)`, never `fs.readFile(absolutePath)`. The renderer never sends an absolute path, except one returned by a main-process folder picker.
2. **Typed.** Request, response and event types live in one shared module that both sides import.
3. **Validated.** Every request is checked against a runtime schema in the main process before any work starts. Unknown fields are rejected, strings and arrays are length-bounded.
4. **Sender-checked.** Every handler checks that the message came from the app's own frame, following Electron's guidance to validate the sender of all IPC messages ([Electron security][el-security], item 17).
5. **No capability handles.** The renderer receives data (file text, diff hunks, status rows), never a handle that grants further access.

The following detail is Suggestion (not discussed):

- **One result shape.** Every request resolves to `{ok: true, value}` or `{ok: false, error}`, never a thrown exception across the bridge.
- **Error codes.** `error` carries a stable `code`, a user-safe `message` and a `retryable` flag:

  | Code | Meaning |
  |---|---|
  | `VALIDATION` | The request failed schema validation. Always a bug in the renderer. |
  | `NOT_FOUND` | The project, thread or path does not exist. |
  | `OUTSIDE_ROOT` | The resolved path left the canonical project root. |
  | `LIMIT` | A size, entry or time limit was hit. The message says which. |
  | `UNSUPPORTED` | The connected Nanocoder does not offer the capability. |
  | `UNAVAILABLE` | The desktop service has not been installed yet. |
  | `STORE_CORRUPT` | The metadata store could not be recovered. |
  | `STORE_TOO_NEW` | The database needs a newer desktop version. |
  | `AGENT_UNAVAILABLE` | The Nanocoder process is not running or not ready. |
  | `BUSY` | Another root turn is running in this project's process (`CHAT-17`). |
  | `DENIED` | The user or policy refused the action. |
  | `INTERNAL` | Anything else. Details go to the diagnostics ring, never to the message. |

- **Safe messages.** Error messages contain project-relative paths only, never secrets, environment values or stderr.
- **Ordered streams.** Events pushed from main carry a per-thread sequence number. A renderer that sees a gap asks for a fresh snapshot instead of guessing. A failed snapshot read is retried with backoff (0.5 to 8 seconds, five tries), then left to the next live event; while it waits, at most 500 events are held for the thread, and past that only the newest sequence is kept, so the snapshot that ends the wait must reach it.
- **Bounded event rate.** High-rate ACP chunks are batched before they cross IPC, so a fast model cannot flood the renderer.
- **Cancellable work.** Long requests (large diffs, deep listings) accept a cancellation ID.

### Milestone 1 shared contracts

Step 0 defines the workspace requests, values and events in [`source/shared/ipc.ts`](../source/shared/ipc.ts), beside the unchanged technical-gate bridge. [`workspace.ts`](../source/main/ipc/workspace.ts) registers every workspace request through `registerHandler`, with strict schemas and the usual sender check (`SEC-02`). A missing service returns `UNAVAILABLE`, not a privileged fallback.

| Contract | Implemented by |
|---|---|
| `store:get-settings`, `store:update-settings`, `store:get-ui-state`, `store:update-ui-state`; `DesktopStore`, `DesktopStoreFactory`, `SqlDriver`, `SqlDatabase`, `SqlStatement` | Phase 1.1 (`DATA-01`, `DATA-09`, `DATA-10`, `DEC-04`) |
| `projects:list`, `projects:add`, `projects:open`, `projects:locate`, `projects:remove`, `projects:set-default-mode`; `ProjectService` | Phase 1.2 (`CHAT-01`, `CHAT-02`, `DEC-30`, `DEC-31`), using phase 1.1 repositories |
| `supervisor:get-state`, `supervisor:start`, `supervisor:stop`; `NanocoderSupervisor` | Phase 1.3, first build item |
| `supervisor:get-capability-gates`; `CapabilityGate`, `CapabilityGates`, `VersionPolicyResult` | Phase 1.4 (`ACP-03`, `ACP-04`, `CHAT-15`) |
| `supervisor:restart`, `supervisor:get-diagnostics`, `supervisor:export-diagnostics`; `DiagnosticsService`, exit and retry fields in `SupervisorState` | Phase 1.3 recovery and diagnostics follow-up (`ACP-17`, `SEC-08`), not step 0 or wave 1 |
| `threads:*`; `ThreadService`, `ThreadInfo`, `ThreadSnapshot` | Phases 1.5 to 1.9, including discovery, resume, archive, removal, explicit history deletion, mode, prompt, cancel and permission intents |
| `projects:event`; `ProjectEvent` | Supervisor and project/thread services as they land |

`registerIpcHandlers` accepts `WorkspaceServices`; implementations supply the store, project service, supervisor and thread service without changing the bridge. Main-only interfaces live in `source/main/store/contracts.ts`, `source/main/nanocoder/supervisor-contracts.ts` and `source/main/ipc/workspace-services.ts`. No SQLite library types or process handles reach the renderer. The supervisor's connection accessor is main-only.

Phase 1.1 supplies the real store from [`source/main/store/index.ts`](../source/main/store/index.ts), opened at `userData/desktop.sqlite` before any window and only after Electron grants the profile's single-instance lock. A second instance quits and asks the owner to show and focus its window, or create one if none remains. Second-instance and activation requests share one gate: first readiness fulfils the initial window demand after the store and IPC are ready, coalescing startup requests without opening the store again. Both `before-quit` and `will-quit` stop the gate permanently, discarding startup demand and all later window requests. Startup skips opening the store after stop; an in-flight open that completes after stop is closed without registering IPC or creating windows. `store:*` requests persist validated settings and UI state in atomic read/merge/write transactions; project/thread actions still wait for their services. The `node:sqlite` adapter is isolated behind `SqlDriver`. Numbered migrations, upgrade backups and integrity recovery are described in [`data-model.md`](data-model.md#migrations). Shutdown uses the existing disposal order: supervisor and ACP cleanup finish before the store closes.

Projects and threads use desktop UUIDs. A renderer supplies IDs, not roots, trust flags or a deletion-confirmed flag. Project selection, relocation, trust and history-deletion confirmation remain main-owned. Start requires a trusted stored project. Explicit retry resolves an existing stored identity and repeats the native trust flow when Nanocoder refuses; it never grants trust from renderer data. Both paths re-check canonical roots and Nanocoder's own trust, and preserve `DEC-30` and `DEC-31`.

Settings and UI updates allow known fields only, with bounded lists and window coordinates. Runtime override paths can be stored by main but cannot be set through a renderer settings patch. Neither patch accepts secrets, transcripts, file contents or tool output (`DATA-04`, `SEC-07`). Thread snapshots and turn events are transient only.

Every disabled feature has a reason in the gate result. Version results distinguish bundled, supported, untested and refused versions. `ProjectEvent` carries its project ID; turn batches also carry the thread ID. Project-state sequences and per-thread turn sequences are separate. On a gap, callers fetch supervisor state, capability gates, project/thread lists or a thread snapshot as appropriate. Subscriptions pass event data only and return an unsubscribe function.

Diagnostics export requests identify a captured snapshot, never renderer-supplied lines or a destination path. The main-only diagnostics service reviews that exact snapshot with the user and asks for the destination before writing; an expired, foreign or unknown snapshot is refused (`SEC-08`). Step 0 exported nothing; phase 1.3 implements this reviewed export.

## ACP over stdio

Decided ([whitepaper, Architecture][wp-arch]): standard output is protocol only, and standard error is kept in a bounded, redacted, in-memory diagnostic ring.

| Concern | Behaviour | Status |
|---|---|---|
| Launch | Trusted absolute runtime, argument array, no shell, working directory set to the canonical project root (`ACP-01`, `SEC-05`). | Decided |
| Framing | Newline-delimited JSON-RPC through the ACP SDK's NDJSON stream. Nanocoder writes the protocol to stdout and startup failures to stderr ([source][nc-server]). | Decided |
| Protocol violations | A line on stdout that is not a valid frame ends the connection and marks the process failed, with the raw line kept only in the stderr ring (`ACP-15`). | Suggestion (not discussed) |
| stderr ring | In memory only, bounded by size (256 KiB is a starting point), redacted before storage, never written to disk, shown in a diagnostics view, exported only after the user reviews it (`ACP-16`, `SEC-08`). | Decided (ring); the size is a Suggestion (not discussed) |
| Shutdown | Close every loaded session when advertised, let cancelled prompts settle, then close stdin ([source][nc-shutdown]). Escalate to termination and forced kill on bounded deadlines. | Suggestion (not discussed) |

## Process policy

| Rule | Detail | Status |
|---|---|---|
| One ACP process per project | Started on first use of a project, working directory at the canonical root. | Decided ([Process policy][wp-process]) |
| One root turn at a time | The desktop refuses a new prompt in any thread of a project while another thread in the same process is mid-turn (`CHAT-17`). Nanocoder will not do this for you: it queues prompts within a session ([source][nc-queue]) but runs different sessions concurrently, while model state ([source][nc-model]) and the subagent approval handler ([docs][nc-acp-limits]) are shared by the whole process. | Decided |
| Bounded subagents | Nanocoder enforces a delegation depth of 2 and at most 5 concurrent subagents ([source][nc-subagent-limits]). The desktop shows their parent-child status and cancellation where Nanocoder exposes it (`SUB-`). | Decided (bounds are Nanocoder's) |
| Idle shutdown | After a period with no running turn and no open thread for the project, close open sessions (`session/close`) and stop the process. Resume on next use (`ACP-23`). | Decided in principle ("resumes persisted sessions after idle shutdown"); the period is a Suggestion (not discussed) |
| One active project | v1 shows one active project at a time ([Main window][wp-window]). A background project's running turn keeps running in its own process (`DEC-46`). | Decided |
| Queued follow-up | Main holds one replaceable follow-up for the running thread. On its natural `end_turn`, the same live renderer workflow can submit it once through the ordinary guarded send path. A held follow-up requires an explicit send. | [Issue #70](https://github.com/Nano-Collective/nanocoder-desktop/issues/70) |
| Parallel root turns | Future work, after Nanocoder isolates model state per session. | Decided (deferred) |

## Phase 1.3 supervisor implementation

[`supervisor.ts`](../source/main/nanocoder/supervisor.ts) implements the main-only supervisor contract without importing Electron. Its project-ID map coalesces starts for the same project and refuses a second live identity for the same canonical root. Ordinary starts require trusted, available main-owned metadata. Native and recent-project opening use the explicit pre-trust probe (`DEC-30`) and the same stored project identity. Before probing, main announces the actual stored project through the supervisor's sequenced `project` event. Recovery controls stay bound to that attempted ID and derive process state from `SupervisorIndex`, never from the last unrelated project event.

Every launch resolves the runtime with the canonical root as an excluded location. Explicit overrides do not bypass containment. Native realpath resolves symlinks and the volume's case aliases before component comparisons; POSIX names are not blindly case-folded. Roots and runtime paths are checked again immediately before each ACP or trust launch, including after an asynchronous lookup or trust confirmation. A changed root or runtime fails closed.

Session notifications and permissions retain their project and session IDs inside main. Supervisor and capability events share the per-project metadata sequence. ThreadService alone maps saved Nanocoder identities to desktop thread IDs and owns independent per-thread transient snapshot sequences. Main forwards only these mapped turn events, never raw supervisor session IDs. Conversations, drafts, permission cards and terminal results remain project/thread-scoped in memory. The optional terminal result advances the same thread sequence, even with no content events; accepted user turns and replay-prefix replacement clear it.

Connecting initialises the ACP process without creating or resuming a session. New threads are metadata-only until their first prompt. ThreadService stores the actual mode-ready session ID before publishing content. A failed history open or recovery keeps that ID, title, activity and readable prefix. Only Nanocoder's `NOT_FOUND` marks the owning thread view-only, with the shared missing-history reason, hidden composer, explicit same-thread retry and metadata-only new/remove actions (`CHAT-09`). Retryable resume, capability and mode failures mark it failed with the safe reason and an explicit same-thread retry. Sending and controls remain refused until that same saved history reopens successfully. This deliberately replaces TechnicalSessions' former fresh-session retry. A changed root/cwd refuses before resume. Automatic recovery of an already-crashed process remains unavailable until the saved history and safe mode are restored, with no replacement session or re-prompt. Reloading, losing or closing the renderer cancels pending approvals and stops active, starting or scheduled-recovery processes; idle projects become eligible for idle shutdown. Detach also cancels reopen demand queued behind an idle stop and awaits every tracked operation, even if another stop fails. No hidden approval is allowed on the user's behalf.

Stop cancels timers and pending approvals, and aborts lookups, initialisation, probes and trust confirmations. A late lookup or confirmation cannot start or trust anything. Shutdown closes advertised sessions, lets cancelled prompts settle, closes stdin and the connection, then escalates to termination and forced kill on bounded deadlines. All project stops settle before supervisor disposal returns, even when one fails, so the existing lifecycle can close storage afterwards. Descendant process-tree hardening remains later work.

Only an unexpected exit of a ready process schedules recovery (`ACP-17`). Initialisation failures, trust refusals, unsupported versions, failed session recovery and explicit stops never do. Recovery repeats the runtime, canonical-root, trust and capability gates. It resumes the selected Nanocoder session and confirms a supported non-`yolo` mode before publishing ready, then applies Nanocoder's saved replay, including an empty replay. An ordinary reopen without replay preserves the conversation. Successful recovery clears the current failure banner and badge, while the failed turn remains a transient history item. It never resends a prompt. Stale completion cannot overwrite the recovered generation. Explicit retry uses an existing stored identity, refuses changed roots and resets the bounded retry budget. After an initial failure with no prepared session, retry also finishes main-owned opening and safe-mode session preparation before enabling the composer.

Idle shutdown uses a small injected activity source rather than owning ThreadService (`ACP-08`, `ACP-23`). A running turn, open thread, preparation or recent activity prevents it. Turn completion starts a fresh idle period. The technical gate supplies attachment activity; phase 1.5 must supply durable thread activity. Next use starts the process through the same gates and resumes its cached session.

Diagnostics combine retained and current redacted stderr into an immutable, project-scoped capture (`SEC-07`, `SEC-08`). Main owns the ring before initialisation, so a failed launch cannot lose it. Captures project only recognised metadata: allowlisted method names, typed startup PID and the matching main-owned root, and the stdin-closed marker. Arbitrary text, unknown fields, protocol stdout and private payloads are omitted, including multiline continuations and escaped credential keys. Oversized partial lines are discarded without exposing a secret split over chunks. Main shows the exact captured lines in a native review dialog, defaults to cancel, then asks for a new file destination. Export refuses existing files and symlinks, writes with mode `0600`, and never transmits anything. Expiry is checked before review, after review and after destination selection.

Current engineering defaults are Suggestions (not discussed), not new product decisions: three automatic attempts after 1, 2 and 4 seconds; a five-minute idle period; a 256 KiB capture limit; eight captures retained for ten minutes. Successful initialisation alone does not reset the crash-loop budget. Explicit retry does, and so does a process that ran for ten minutes before it exited. Clocks and idle activity are injectable for deterministic tests. Recovery/diagnostics controls have their own styles and plain props so the workspace shell can mount them without taking process ownership.

## Sources of truth

From the [whitepaper, Sources of truth][wp-truth] (Decided), with the reading rules this plan adds.

| Data | Source of truth | Desktop rule |
|---|---|---|
| Model conversation and continuation | Nanocoder session file | Rendered from ACP replay. Never copied into SQLite (`DATA-04`). |
| Current file contents and path search | Filesystem | Read and walked on demand through the file service within explicit bounds (`DEC-52`). Never cached or indexed to disk. |
| Change status and review | Git repository and index | Recomputed from `git`. Agent events only label which files a turn touched. |
| Navigation, recent and archive state, touched-file summaries, subagent-run projections, UI state | Desktop SQLite | Owned by the desktop. Losing it loses navigation, not history (`DATA-08`). |
| Browser cookies, storage, cache, history | Browser partition | Owned by Electron's session storage for that partition. Cleared from settings (`BRW-08`). |
| Directory trust | Nanocoder's trust store for Nanocoder; the desktop's `trusted` flag for Git and watchers | One prompt sets both (`DEC-30`, [Directory trust](acp-integration.md#directory-trust)). |

## Thread state machine

The states are Decided ([whitepaper, Thread states][wp-states]). The behaviour table is how this plan reads them.

```mermaid
stateDiagram-v2
    [*] --> New
    New --> Ready: session created
    Ready --> Running: prompt submitted
    Running --> WaitingApproval: protected tool
    WaitingApproval --> Running: allow or reject
    Running --> Ready: turn completed
    Running --> Interrupted: cancel
    Running --> Failed: process or turn failure
    Interrupted --> Ready: resume
    Failed --> Ready: restart and resume
    Ready --> ViewOnly: persisted session missing
    Failed --> ViewOnly: recovery unavailable
```

| State | Entered when | The user can | Leaves when |
|---|---|---|---|
| New | The user starts a thread. No Nanocoder session exists yet. | Type a first prompt. | `session/new` returns a session ID, which is stored before anything else (`CHAT-04`). |
| Ready | A session exists and no turn is running. Also the state after replay on resume. | Send a prompt (unless another thread in the project is running, `CHAT-17`), change mode or model, rename, archive. | A prompt is submitted, or a resume finds the session missing. |
| Running | `session/prompt` is in flight. | Watch the stream, cancel. | The prompt resolves (`end_turn` and similar: Ready; `cancelled`: Interrupted), rejects (Failed), or a permission request arrives (WaitingApproval). |
| WaitingApproval | Nanocoder sent `session/request_permission`, or the browser broker needs a sensitive-action decision. | Choose one of the offered options, or cancel the turn. | The user answers. A cancel while waiting answers the request as cancelled and moves to Interrupted. |
| Interrupted | The user cancelled and Nanocoder returned `stopReason: cancelled`. | Send the next prompt. | The next prompt is submitted (the whitepaper's "resume"). |
| Failed | The process exited, the connection broke, or the prompt request rejected. | See the error, open diagnostics, retry. | The supervisor restarts Nanocoder and `session/resume` succeeds (Ready), or the session is gone (ViewOnly). |
| ViewOnly | `session/resume` reports the session is not on disk, for example after Nanocoder's retention deleted it (`ACP-19`). | Read the desktop metadata (title, last activity, touched files), start a new thread in the same project, remove the thread. | Never, for this thread. |

Rules:

- **Archive is separate.** Archived is UI metadata on any state, not a lifecycle state (`CHAT-13`).
- **Replay has a loading phase.** While `session/resume` replays history, the thread is Ready but its composer is disabled until the response arrives. Suggestion (not discussed): name this "Ready (replaying)" in the UI state rather than adding a lifecycle state.
- **Run state is recorded.** The last known run state is stored in `THREAD.run_state` so a crash is visible on the next launch: a thread recorded as Running or WaitingApproval when the app starts is shown as Interrupted, because the store marks it so as it opens (`DATA-02`). The next prompt resumes the saved session, and history is not lost beyond the turn Nanocoder had not saved yet.

## Sequences

### Startup and capability negotiation

```mermaid
sequenceDiagram
    participant U as User
    participant R as Renderer
    participant M as Main
    participant S as Supervisor
    participant N as Nanocoder (--acp)

    U->>R: Open project
    R->>M: projects.open(projectId)
    M->>M: Canonicalise root, check desktop trust
    M->>S: ensureProcess(projectId)
    S->>S: Resolve trusted absolute runtime and entry point
    S->>N: spawn [runtime, entry, "--acp", ...flags], cwd = canonical root
    alt Directory not trusted by Nanocoder
        N-->>S: stderr message, exit 1
        S->>U: Native trust prompt with Nanocoder's reason (DEC-30)
        alt User trusts the folder
            S->>N: Trust launch: NANOCODER_TRUST_DIRECTORY=1, stdin closed
            S->>N: spawn again without it, then initialize
        else User declines
            S-->>R: Not opened, with Nanocoder's message
        end
    else Started
        S->>N: initialize(protocolVersion, clientCapabilities: fs.readTextFile only)
        N-->>S: protocolVersion, agentCapabilities, agentInfo.version
        S->>S: Check version against supported range
        S->>S: Build feature gates from capabilities and probes
        S-->>R: Ready, with the enabled and disabled feature list
    end
```

Details: [`acp-integration.md`](acp-integration.md#capability-negotiation-at-startup).

### Resume

```mermaid
sequenceDiagram
    participant U as User
    participant R as Renderer
    participant S as Supervisor
    participant N as Nanocoder
    participant F as Session files

    U->>R: Open existing thread
    R->>S: threads.open(threadId)
    S->>S: ensureProcess(projectId)
    S->>N: session/resume(sessionId, cwd, mcpServers)
    N->>F: Read persisted session
    alt Session found
        F-->>N: Messages and metadata
        N-->>S: session/update replay (user, thought, message, completed tool calls)
        N-->>S: Resume response (modes, config options, _meta artefacts)
        S->>N: session/set_mode(thread mode, checked against availableModes)
        S-->>R: Rebuilt conversation, thread Ready
    else Session missing
        N-->>S: Error "Session not found on disk"
        S-->>R: Thread ViewOnly, with recovery actions
    end
```

The desktop uses `session/resume`, not `session/load`, for this path. At the inspected commit, `session/load` with an unknown ID creates an empty in-memory session instead of failing ([source][nc-load]), which would hide a missing session.

### Permission request

```mermaid
sequenceDiagram
    participant U as User
    participant R as Renderer
    participant S as Supervisor
    participant N as Nanocoder

    R->>S: prompt(threadId, content)
    S->>N: session/prompt
    N-->>S: session/update tool_call (pending)
    N->>S: session/request_permission(toolCall, options)
    S->>S: Thread state WaitingApproval
    S-->>R: Permission card with Nanocoder's options
    alt User chooses an option
        U->>R: Allow once, allow always or reject
        R->>S: permissions.answer(requestId, optionId)
        S-->>N: outcome: selected(optionId)
    else User cancels the turn
        U->>R: Cancel
        R->>S: turns.cancel(threadId)
        S-->>N: outcome: cancelled
        S->>N: session/cancel
    end
    N-->>S: tool_call_update (in_progress, then completed or failed)
    N-->>S: Prompt response (stopReason)
    S->>S: Thread state Ready or Interrupted
```

Subagent tool approvals arrive the same way, with tool call IDs prefixed `subagent:` ([source][nc-subagent-approval]). See [`subagents.md`](features/subagents.md).

### Browser tool call

This sequence passes the browser server in `mcpServers` on each session and serves it over HTTP (`DEC-47`). It needs the Nanocoder change from [#116][i116], released in 1.32.0. Phase 3.7 built the server, the per-session secrets and one read-only status tool, and phase 3.8 the broker. Until phase 3.9 adds the desktop approval step, the sensitive actions below are refused rather than asked about.

```mermaid
sequenceDiagram
    participant U as User
    participant N as Nanocoder
    participant B as Browser-control broker
    participant V as Browser view

    Note over N,B: The desktop passed its browser MCP server in mcpServers on session/new or session/resume
    N->>N: Model calls a browser tool (for example click)
    N->>N: Nanocoder's own approval policy for MCP tools
    N->>B: tools/call click(selector)
    B->>B: Validate arguments, check active tab and origin policy
    alt Sensitive action (submit, purchase, permission change, deletion, download)
        B->>U: Desktop approval request, shown in chat and browser
        U-->>B: Approve or reject
    end
    alt Allowed
        B->>V: Perform bounded action
        V-->>B: Result and page state
        B-->>N: Observation, labelled as untrusted page data
    else Rejected or outside policy
        B-->>N: Error result naming the policy that refused it
    end
    B-->>U: Action and observation recorded in the chat and browser activity
```

### Crash recovery

```mermaid
sequenceDiagram
    participant R as Renderer
    participant S as Supervisor
    participant N1 as Nanocoder (old)
    participant N2 as Nanocoder (new)

    N1--xS: Process exits or stdout closes
    S->>S: Keep stderr ring, record exit code and signal
    S->>S: Mark running threads Failed, answer pending permissions as cancelled locally
    S-->>R: Failure with redacted diagnostics
    R->>S: Retry (user action, or automatic with backoff)
    S->>N2: spawn and initialize
    N2-->>S: Capabilities
    S->>N2: session/resume(sessionId) for the open thread
    alt Session found
        N2-->>S: Replay up to the last saved state
        S-->>R: Thread Ready
    else Session missing
        S-->>R: Thread ViewOnly
    end
```

Each crash path has a test (phase 4.6, `ACP-17`):

| Path | Ends in | Proved by |
|---|---|---|
| Nanocoder exits during a turn, a limited number of restarts succeed | Failed, then Ready after `session/resume` | `supervisor-recovery.e2e.ts`, `supervisor-recovery.spec.ts` |
| Nanocoder keeps crashing | Failed with a reason; no further restart until the user retries, or until a later process runs ten minutes without crashing | `supervisor-recovery.e2e.ts` crash-loop limits |
| Nanocoder exits before `initialize` returns, as on a trust refusal | The reason and the trust prompt; never an automatic restart | `supervisor.spec.ts`, `trust.spec.ts` |
| `session/resume` reports the session is gone | ViewOnly with the retention notice (`ACP-19`) | `thread-service.spec.ts`, `replay-gates.e2e.ts` |
| The app is killed during a turn | Interrupted on the next launch; the next prompt resumes the session | `crash-recovery.e2e.ts`, `store.spec.ts` |
| The terminal utility process dies | The terminal is Failed, its process tree is cleaned, main stays up, restart works | `terminal.e2e.ts` (`TERM-01`) |
| A permission request was pending when the process died | Answered as cancelled; no authority survives | `permissions.spec.ts`, `thread-service.spec.ts` |

Nanocoder saves the session in a `finally` block after each prompt ([source][nc-save]), so a crash mid-turn loses that turn's unsaved output. The replay shows the last saved state, not the partial stream the user saw. Automatic restart is limited (Suggestion (not discussed): at most three attempts with increasing delay, then wait for the user) so a crash loop cannot spin.

## Proposed source tree

Proposal, not a decision. It follows the NC convention of `@/*` mapped to `source/*` with `tsc-alias` ([Stack suggestions][stack]) and keeps `.spec.ts` files beside their source. The final shape depends on the bundler choice (`OQ-23`).

```text
source/
  main/
    index.ts                  App lifecycle and window creation
    ipc/                      One handler module per domain, schema validation, sender checks
    projects/                 Project registry, canonical roots, trust
    nanocoder/
      runtime.ts              Resolve the trusted runtime and entry point
      supervisor.ts           Spawn, restart, idle shutdown
      acp-client.ts           ClientSideConnection, session routing
      capabilities.ts         Feature gates from initialize and probes
      stderr-ring.ts          Bounded, redacted ring
    files/                    Canonicalisation, listing, preview, watching, ACP reads
    git/                      Invocation, NUL status parser, diff parser
    pty/                      PTY host
    browser/                  WebContentsView, partition, permission and download handlers
    browser-control/          Broker, origin policy, MCP server
    store/                    SQLite connection, migrations, repositories
  preload/
    index.ts                  contextBridge API
  renderer/
    main.tsx
    app/                      Routing and state
    features/
      chats/
      subagents/
      files/
      review/
      terminal/
      browser/
      settings/
  shared/
    ipc/                      Channel names, request and response types, error codes
    acp/                      Renderer-facing projections of ACP updates
```

[wp-arch]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L189-L246
[wp-process]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L277-L284
[wp-window]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L147-L166
[wp-truth]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L344-L355
[wp-states]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L168-L187
[wp-threat]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L585-L633
[stack]: https://docs.nanocollective.org/collective/projects/stack-suggestions
[el-security]: https://www.electronjs.org/docs/latest/tutorial/security
[i116]: https://github.com/Nano-Collective/docs/issues/116
[nc1731]: https://github.com/Nano-Collective/nanocoder/pull/1731
[nc-acp-req]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/docs/features/acp.md?plain=1#L77-L82
[nc-acp-limits]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/docs/features/acp.md?plain=1#L84-L88
[nc-server]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-server.ts#L24-L83
[nc-shutdown]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-server.ts#L85-L102
[nc-queue]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-agent.ts#L204-L215
[nc-model]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-agent.ts#L611-L616
[nc-load]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-agent.ts#L167-L196
[nc-save]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-agent.ts#L473-L502
[nc-subagent-limits]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/subagents/subagent-executor.ts#L70-L74
[nc-subagent-approval]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-conversation.ts#L90-L160
