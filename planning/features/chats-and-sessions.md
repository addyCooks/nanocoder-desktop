# Chats and sessions

Projects, threads, durable resume, view-only threads, approvals, and model and mode controls.

- Status: Draft
- Last updated: 2026-12-02
- Drafted by: @akramcodez

## Purpose

Let the user add a project, start or resume durable Nanocoder chats, follow each turn as it streams, approve or reject protected operations, and pick up the same chat after a full restart ([whitepaper, v1 scope][wp-scope], items 1, 2 and 7). Visual design: see [`DESIGN.md`](../../DESIGN.md).

## v1 requirements

| ID | Requirement | Status and source |
|---|---|---|
| CHAT-01 | Add a project by choosing a folder in a main-process picker. Store its canonical root, session cwd and display name. Git is not required; Git review is disabled without it (`GIT-13`). | Decided ([whitepaper][wp-identity]) |
| CHAT-02 | Ask the user to trust a project before starting Nanocoder, Git or watchers in it, listing what Nanocoder will run. One prompt covers the desktop and Nanocoder ([Directory trust](../acp-integration.md#directory-trust)). | Proposed (awaiting @will-lamerton) (`DEC-30`) |
| CHAT-03 | List a project's threads by last activity, with archived threads separate. | Decided ([whitepaper][wp-states]) |
| CHAT-04 | A new thread calls `session/new` on first prompt and stores the session ID before showing anything else. | Decided ([whitepaper][wp-durable]) |
| CHAT-05 | Stream user messages, reasoning, agent messages, tool calls, tool updates (with diffs when Nanocoder sends them) and available commands, in order. | Decided ([whitepaper][wp-scope]) |
| CHAT-06 | Show each permission request with Nanocoder's own options; the turn waits until the user answers or cancels. | Decided ([whitepaper][wp-threat]) |
| CHAT-07 | Cancel a running turn (`ACP-09`). | Decided ([whitepaper][wp-states]) |
| CHAT-08 | After the app and Nanocoder restart, opening a thread resumes it with `session/resume` and the next prompt continues with the model context intact (`SP-06`). | Decided ([whitepaper][wp-resume]) |
| CHAT-09 | A thread whose session is missing becomes view-only: it shows desktop metadata (title, last activity, touched files), says why, and offers "＋ new thread in {project}", "retry this same thread" and "remove from desktop". Retry re-runs the explicit same-thread resume with no new authority; if Nanocoder still cannot find the session, the thread stays view-only. | Decided ([whitepaper][wp-states]); actions decided in `DEC-42` |
| CHAT-10 | Model, provider and reasoning effort controls use Nanocoder's config options (effort only when Nanocoder offers its `thought_level` option for the current model; the provider picker lists configured providers and the model picker includes effort when available), are disabled while any turn in the project runs, and are labelled for what a change reaches: this thread when Nanocoder advertises per-session model state, otherwise the whole project (`ACP-14`). | Decided that model state was process-global ([whitepaper][wp-risks]); the per-session label is `DEC-51`, Proposed (awaiting @will-lamerton); the guard is Suggestion (not discussed) |
| CHAT-11 | A mode control offers Nanocoder's five modes, is set on every new or resumed session, and changes only between turns (`ACP-13`). New threads start in the project default, `normal` unless the user chose another with "Use as this project's default". `yolo` needs a confirmation and is never a default or restored ([Session mode](../acp-integration.md#session-mode)). | Proposed (awaiting @will-lamerton) (`DEC-31`) |
| CHAT-12 | Titles come from `_nanocoder/sessionTitleChanged`; the user can rename through `renameSession` when available. | Suggestion (not discussed), based on [#122][pr122] |
| CHAT-13 | Archive and unarchive are desktop metadata only. Archive asks for confirmation in the renderer first, with cancel holding initial focus and Escape cancelling. | Decided ([whitepaper][wp-states]); confirmation per `DEC-41` |
| CHAT-14 | "Remove from desktop" removes desktop rows, after a renderer confirmation with cancel holding initial focus. "Delete chat history" also calls `session/delete`, after a separate native confirmation. | Suggestion (not discussed); confirmations per `DEC-41` |
| CHAT-15 | Process failures, unsupported capabilities and version problems are shown in the thread and the project, with the redacted diagnostics available. | Decided ([whitepaper, Engineering requirements][wp-scope]) |
| CHAT-16 | The composer sends text with up to four validated images (3 MiB each) and attached resources including files from the browser (`FILE-08`), review comments (`GIT-07`), cited passages from replies and the browser URL and title (`BRW-10`). Both chats can reopen a pending image, annotate, remove connected background pixels, erase and resize a copy before sending. Attached context is transient: it goes into the prompt, not into desktop storage. | Decided ([whitepaper][wp-git-section]) |
| CHAT-17 | Only one root turn runs per project process. While one thread runs, other threads in the project can be read but not prompted, and say why. Another project is not affected: its turn keeps running in its own process (`CHAT-22`). | Decided ([whitepaper, Process policy][wp-process]) |
| CHAT-18 | The conversation is fully keyboard operable; new content is announced to assistive technology at a polite rate; permission requests move focus to the request and are announced assertively. | Decided as a v1 goal ([whitepaper, Milestone 4][wp-next]); specifics are Suggestion (not discussed) |
| CHAT-19 | Show per-turn usage and cost when Nanocoder provides it in `_meta`. Show a context-window gauge only when Nanocoder reports context use; at `8a5f4d4` it sends per-turn token counts but no context-window figure, so the gauge stays hidden. | Suggestion (not discussed) |
| CHAT-20 | Offer Nanocoder's custom slash commands from `available_commands_update`. Do not present Nanocoder's built-in `/help` reply as desktop help, since it is written for the VS Code sidebar. | Suggestion (not discussed), based on [source][nc-slash] |
| CHAT-21 | `ask_user` questions render as selectable options only, since ACP permission options have no text input. Main recognises them by shape and adds a display-only hint, and the desktop shows them in the question dialog. Closing the dialog does not answer. | Decided by Nanocoder's behaviour ([docs][nc-acp-limits]); hint per `DEC-41` |
| CHAT-22 | Switching project does not stop a running turn. The project keeps running it in the background and shows a marker in the rail, and a turn that waits for approval is never answered automatically. While the window is unfocused, an OS notification fires as an extra for both background projects and the selected project, with active-project attention cleared when the window regains focus. The marker and OS notification carry generic text with no command, file name or message text (`SEC-07`); unsigned macOS builds cannot deliver native notifications. Quitting, or closing a window, with an unfinished turn asks whether to wait or to cancel and leave; keeping the turn running is the default. Switching back never uses `session/resume` for a running thread. | Decided (`DEC-46`); built in phase 1.9, extended in #64 |
| CHAT-23 | Pin the session behind each thread where Nanocoder offers `_nanocoder/pinSession`, so retention cannot delete it. For a session that is not pinned, warn before it expires under Nanocoder's retention, from the desktop's own last activity, for threads in every project, and say where Nanocoder's session settings are. The desktop never edits them. | Decided (`DEC-45`); built in phase 4.6. The desktop pins a session after a resume and after each finished turn, where a probe confirmed Nanocoder's `pinSession`, and remembers that it did. An unpinned thread idle for the last 7 days of Nanocoder's limit (fewer for very short limits) shows "deleted in N days" in the thread list with the limits and where to change them, and is announced once. Active threads in every project count; archived and view-only threads do not. The limit is the `retentionDays` Nanocoder reported, kept in the desktop's store, or the 30 day default until it reports one. The count limit cannot be predicted from the desktop's data, so the notice names it but nothing warns about it |

## Behaviour

### Local plans and activity (DEC-58)

The sidebar shows an in-memory activity inbox and project notes. A plan needs review and approval before a one-off or recurring run. Each due run starts a separate normal-mode thread in the approved trusted folder. Busy projects wait, missed intervals do not accumulate and failed plans stop. Editing pauses a plan. Reloading or quitting discards schedules and notes, while sent prompts follow normal thread retention (CHAT-04, CHAT-06).


### Composer by thread state

| Thread state | Composer | Notes |
|---|---|---|
| New | Enabled | The first send creates the session (`CHAT-04`). |
| Ready | Enabled, unless another thread in the project is running | Then disabled with "another thread is running" (`CHAT-17`). |
| Running | Enter queues one text follow-up. Cancel remains available. | The chip shows what will run next. The user can replace or remove it. |
| WaitingApproval | Disabled; focus on the permission request (`A11Y-02`) | |
| Interrupted | Enabled | |
| Failed | Disabled until the process is back | Retry offered. |
| ViewOnly | Hidden | Recovery actions instead (`CHAT-09`). |

A queued correction starts a new turn. For example, if the user queues “Only change the mobile layout” during “Fix the sidebar layout”, the first turn can still change the desktop layout. To stop that work, the user can cancel, inspect the changes and explicitly send the held correction. The desktop does not interpret either prompt or roll back completed edits.

Only a natural `end_turn` observed by the same live workflow releases the follow-up. Cancellation, limits, refusal, failure, detach and renderer restart leave it held for explicit send. Waiting for or answering an approval leaves the follow-up pending.

In an empty composer, Arrow Up recalls the newest user prompt in this thread and then older prompts. Arrow Down walks forward and clears the composer past the newest prompt. Editing recalled text or switching threads ends navigation. An existing draft or attachments keep their usual caret controls. During a live turn with attachments, recall uses the separately available typed text. On replay, Nanocoder can combine that text with attachment or hook content in one message. Recall requires exact typed text verified for the original turn. After `/clear` removes earlier messages, a surviving prompt can be recalled when its own tool calls identify the turn. If the operating system credential store is unavailable, only live prompts can be recalled. The full replay stays available to read.

With focus in the message field, Cmd/Ctrl+S stashes the text and clears the field. In an empty field the same shortcut restores the only stash, or opens a keyboard-accessible list of first lines, newest first. Choosing a draft removes it from the list and returns the original text, including whitespace. Attachments stay in the composer. Neither action sends a prompt or queues a follow-up. Stashes belong to the thread and expire on full quit.

Selecting text inside one assistant message offers a `cite` action. Choosing it adds a removable chip to the composer with the quote and an optional one-line comment. A selection in a user message, outside a message or across messages offers no action. The quote and comment go into the next prompt as text, once, and removing the chip sends neither. The line saved under the sent message says only that a passage was cited. Citations belong to the thread, survive a window reload and expire on full quit.

### Permission requests

Nanocoder sends the options; the desktop shows them as given. ACP defines four option kinds: `allow_once`, `allow_always`, `reject_once` and `reject_always` (SDK 1.4.0 schema). Each request shows the tool call it belongs to, its kind and the files or command it names. "Always" options change Nanocoder's policy, not the desktop's, so the request says so. A request that matches the `ask_user` shape opens the question dialog with the same offered options instead; see [approvals and cancel](../approvals-and-cancel.md#question-dialog).

### Stop reasons

ACP stop reasons are `end_turn`, `max_tokens`, `max_turn_requests`, `refusal` and `cancelled` (SDK 1.4.0 schema). Every reason other than `end_turn` and `cancelled` is shown to the user with a plain explanation, and the thread returns to Ready.

### Importing existing sessions

When a project is opened, sessions found by discovery (`ACP-18`) that the desktop does not know yet are offered for import, newest first, with their titles. Importing creates a thread row only; nothing is copied from the session.

### Titles and rename

A new thread is titled from Nanocoder's generated title when `_nanocoder/sessionTitleChanged` arrives, otherwise from the first prompt (truncated). A user rename goes through `renameSession` and wins over later generated titles, which matches Nanocoder's own `titleManuallySet` handling.

### Undo a desktop thread change

For five seconds after archive, remove or rename, the toast can restore the
previous desktop metadata. Archive Undo selects the restored thread. Rename
Undo restores the prior title and how it was set. Remove Undo reveals the
original row with its saved session and associations intact. History deletion
still requires separate native confirmation and cannot be undone.

## Explicit deferrals

Indexing unloaded history, pinning, parallel root turns, forking a native session, editing a past prompt in place, and continuing a chat in Scriptura ([#118][i118]).

## Edge cases and failure modes

- **Missing session on resume.** Nanocoder deleted it (retention, `DEC-45`) or the user deleted it elsewhere. ViewOnly (`CHAT-09`), saying retention is the likely cause.
- **Session saved by another client.** The same session can be open in the Nanocoder CLI or VS Code. Nanocoder now locks its session index across processes, but two clients writing the same session file is not prevented. Suggestion (not discussed): warn when the session's `lastAccessedAt` changes while the thread is open.
- **Crash mid-turn.** Replay shows the last saved state, not the partial stream ([`architecture.md`](../architecture.md#crash-recovery)).
- **Prompt while another thread runs.** Refused with `BUSY` (`CHAT-17`). Nanocoder alone would run both.
- **Provider setup (CHAT-10, DEC-51).** The provider picker includes Add provider. With `_nanocoder/providers/setup`, an unconfigured project offers Add provider directly in the composer. Presets use the CLI defaults and only ask for missing credentials. Custom endpoints and model changes support optional discovery, manual IDs and a review step. Discovery and saving require native confirmation and a fresh check of the idle, trusted connection. The confirmation warns that verifying a key against the first selected model may count towards usage. Nanocoder checks it before saving. A failed check leaves the form available for correction. Nanocoder saves project or user settings and holds pasted credentials only in memory. Only an empty draft can adopt the chosen first model after a fresh listing. Older agents use the confirmed single-model `_nanocoder/providers/add` path or terminal instructions.
- **Model change mid-turn.** Disabled (`CHAT-10`).
- **Mode change mid-turn.** Disabled until Nanocoder applies or rejects it ([nanocoder#1857][nc1857]).
- **Nanocoder fails to start.** No provider, untrusted folder, wrong version: show Nanocoder's stderr message with a fix (`CHAT-15`).
- **Project moved or renamed on disk.** The canonical root no longer resolves; the project is marked missing and offers "locate".
- **Lessons from the VS Code client.** Bugs filed against Nanocoder's VS Code ACP client apply here too: switching sessions without waiting for the active prompt ([nanocoder#1717][nc1717]), a failed resume clearing the transcript ([nanocoder#1718][nc1718]), a restart that does not re-sync ([nanocoder#1719][nc1719]), and success notices for failed provider switches ([nanocoder#1721][nc1721]).

## Platform notes

- **macOS.** Nanocoder expands `$VAR` and `${VAR}` references in its configuration from the process environment ([source][nc-env]). An app started from the Dock or Finder does not run the user's shell profile, so keys exported there are missing. The desktop passes its own environment through (`SEC-05`); setup notes must tell users to set provider keys in Nanocoder's config or in a `.env` file in the project root, which Nanocoder loads from its working directory at startup, with shell variables taking precedence ([source][nc-dotenv]).
- **Windows.** Paths in session files may differ in case from the canonical root ([nanocoder#1689][nc1689], open). Compare case-insensitively.
- **Linux.** No platform-specific behaviour expected.

## Security notes

See [`security.md`](../security.md): `SEC-02` (IPC), `SEC-07` (no transcripts stored), `SEC-09` (approvals), `SEC-17` (trust before running project code).

## Dependencies on Nanocoder changes

`session/close` (merged), `set_mode` mid-turn ([nanocoder#1857][nc1857]), `--mode` for ACP and an error for unknown modes (`DEC-31`), retention handling: archive instead of delete, or a way to keep referenced sessions (`DEC-45`). See [`acp-integration.md`](../acp-integration.md#nanocoder-changes-needed).

## Open questions

`OQ-14` (trust, proposed in `DEC-30`) and `OQ-15` (starting mode, proposed in `DEC-31`). `OQ-16` (retention) and `OQ-19` (switching project mid-turn) are answered in `DEC-45` and `DEC-46`.

## Acceptance criteria

| Criterion | Success item |
|---|---|
| A real repository opens and its threads list. | `SP-02` |
| A new thread streams messages, reasoning and tool cards from a real provider. | `SP-03` |
| A protected tool shows a permission request; allowing and rejecting both behave as Nanocoder reports. | `SP-04` |
| After quitting the app and ending Nanocoder, the same thread resumes and the next answer uses earlier context. | `SP-06` |
| A thread whose session file was removed opens view-only with a reason. | `SP-06` |

[wp-scope]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L102-L126
[wp-states]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L168-L187
[wp-process]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L277-L284
[wp-durable]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L286-L355
[wp-resume]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L357-L387
[wp-identity]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L389-L398
[wp-git-section]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L400-L452
[wp-threat]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L585-L633
[wp-risks]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L635-L648
[wp-next]: https://github.com/Nano-Collective/docs/blob/3ec3b1c6a21277556a9df3000f4e0f244e35e3bb/content/collective/whitepapers/nanocoder-desktop.md?plain=1#L650-L696
[pr122]: https://github.com/Nano-Collective/docs/pull/122
[i118]: https://github.com/Nano-Collective/docs/issues/118
[nc-slash]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/acp/acp-agent.ts#L252-L371
[nc-acp-limits]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/docs/features/acp.md?plain=1#L84-L88
[nc1689]: https://github.com/Nano-Collective/nanocoder/issues/1689
[nc1717]: https://github.com/Nano-Collective/nanocoder/issues/1717
[nc1718]: https://github.com/Nano-Collective/nanocoder/issues/1718
[nc1719]: https://github.com/Nano-Collective/nanocoder/issues/1719
[nc1721]: https://github.com/Nano-Collective/nanocoder/issues/1721
[nc1857]: https://github.com/Nano-Collective/nanocoder/issues/1857
[nc-env]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/config/env-substitution.ts#L4-L30
[nc-dotenv]: https://github.com/Nano-Collective/nanocoder/blob/8a5f4d46317d93128c531f39b80b5ac6fd2da25b/source/config/index.ts#L55-L66


### Local history tools (DEC-57)

Thread details searches loaded messages among the 100 most recent active threads for this project, without storing a search index. A branch prepares an editable prompt with earlier visible conversation text, limited by the prompt size. It excludes tool results, hidden reasoning and attachments. The user reviews and sends it. File checkpoints show earlier text beside the version on disk. Restoring one existing file requires a native confirmation and a fresh version check, leaving chat history intact.


### Turn navigation and comparison

The timeline appears after two prompts. Hover or focus a marker to preview the prompt and answer. The arrow keys move between markers, Enter jumps and Tab reaches the bookmark button. Bookmarks last until the window reloads or quits. Preview text excludes thought and tool events (CHAT-05).

Tasks and activity can run one explicit prompt in two trusted worktrees of the same repository (CHAT-22). The projects need separate active connections. Each normal-mode turn has independent approval requests. Each checkout may change files. Worktrees share Git history. The comparison shows the last 2,000 characters of each reply and the run time. Model choice requires pre-session model discovery. Older connections use the project default.
