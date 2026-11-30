# App shell

Implementation notes for U.2 from [work list #17](https://github.com/Nano-Collective/nanocoder-desktop/issues/17).

- Status: Draft
- Last updated: 2026-11-04

Visual decisions remain in [`DESIGN.md`](../DESIGN.md). The M1 workspace follows the user-approved revision-4 overhaul (`DEC-40`).

## Composition

`source/renderer/app-shell.tsx` owns compact project/thread navigation, the conversation header, independently scrolling transcript, pinned composer and optional workbench/bottom slots. Ordinary React children fill the slots; no capability or authority moves into the renderer. Unused later slots mount nothing and show no placeholder.

The compact project switcher retains recent-root, add and locate actions. While a project is open, a small "in the background" section appears under the thread rail only when another project is running, needs approval, has finished or has failed. Each row opens that project, and the section is not there otherwise (`CHAT-22`). Thread-title search remains a labelled new idea, not part of M1. Today/earlier ordering stays last activity; archive stays separate. The selected thread reports its state in words as well as a glyph.

At 1240, 1020 and 840 CSS pixels the default sidebar measures 260, 232 and 212 pixels. The rail background extends into a 5px gutter around the rounded conversation pane and between the two panes in split view. When the space inside those gutters has room for a 280px panel and a 420px conversation, the workbench occupies a full-height column alongside the chat header, notices, conversation and terminal. At 840px and below the panel occupies the conversation canvas. The same takeover applies above 840px when the sidebar leaves too little room. The terminal shares the chat column and fits the available height. Navigation commands reveal the requested destination in either layout.

## ACP status

`supervisor-state.ts` consumes existing project-scoped supervisor events. The state index retains canonical-root identity when an exit clears the agent, rejects old/duplicate sequences and inconsistent project IDs, and tombstones removed projects against stale replay. Root lookup ignores those tombstones, so adding the same folder under a new project ID uses the new project's state. Sequences remain scoped to each project, not compared across project IDs.

Runtime in Settings derives ACP ready/exited from the selected project's current supervisor state, not its historical connect result or prompt error. Only ready with an agent produces ready. A stopped/failed process with a reported exit produces exited, showing the actual numeric code when present. Signal-only exits do not invent a code. Other states show no ACP claim. A real ready event after reconnect restores ready. A failed provider turn does not itself imply that the process exited.

Thread details groups information for the selected conversation in the header. Terminal toggles its own drawer. The workbench button reopens its last selected tab within the window, with Files as the initial trusted-project tab and Browser available before trust. Files, Review and Browser share the workbench tab strip.

The header shows turn status during work, approvals, failures, interruptions and view-only history. An idle conversation leaves this space empty. Settings → Runtime shows the independent process status.

## Tests and QA

Pure state tests are beside the reducer. Built-app tests cover real child exit, provider errors, cancelled selection, project isolation and replay on reopen. Logic follows red, green, refactor; the hand-back report records each test's red and green run.

Layout tests cover 1240, 1020, 840 and the exact 839/841 breakpoint, pinned composer, overflow, independently scrolling content and unused-slot absence in both themes. Keyboard checks retain project/thread, composer and Nanocoder approval focus assertions, with the switcher added to the actual order. Native focus and screen-reader acceptance remain separate platform QA.

Captures use the hidden Electron wrapper, fake Nanocoder and temporary profiles, without port 9333. All approved rendered token pairings pass AA without the old design exceptions. See [foundations](ui-foundations.md).
