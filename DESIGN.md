---
version: alpha
name: Nanocoder Desktop
description: Compact coding workspace with system UI typography, monospaced code, neutral surfaces and a blue accent.
colors:
  primary: "#7aa2f7"
  primary-soft: "#202a3b"
  surface: "#161616"
  surface-panel: "#1d1d1d"
  surface-elevated: "#262626"
  on-surface: "#e6e6e6"
  on-surface-muted: "#a8a8a8"
  stroke: "#e6e6e626"
  stroke-soft: "#e6e6e614"
  success: "#9ece6a"
  error: "#f7768e"
  warning: "#e0af68"
  skill: "#e0af68"
  mention: "#7aa2f7"
  heading: "#7aa2f7"
  diff-add: "#202020"
  diff-del: "#242424"
  primary-light: "#0000ee"
  primary-soft-light: "#e6e9fd"
  surface-light: "#ffffff"
  surface-panel-light: "#fafafa"
  surface-elevated-light: "#f0f0f0"
  on-surface-light: "#0a0a0a"
  on-surface-muted-light: "#525252"
  stroke-light: "#0a0a0a1f"
  stroke-soft-light: "#0a0a0a0f"
  success-light: "#28633d"
  error-light: "#a1284c"
  warning-light: "#76510b"
  skill-light: "#76510b"
  mention-light: "#185b7b"
  heading-light: "#0000ee"
  diff-add-light: "#dfede3"
  diff-del-light: "#f4e0e7"
  logo-tile: "#ffffff"
  logo-tile-light: "#ffffff"
typography:
  body-md:
    fontFamily: body
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.8
  body-sm:
    fontFamily: body
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.8
  tab:
    fontFamily: body
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.8
  code-sm:
    fontFamily: code
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.6
  meta:
    fontFamily: body
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.6
  caption:
    fontFamily: body
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.6
  label-section:
    fontFamily: body
    fontSize: 11px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0.12em
  label-inline:
    fontFamily: body
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0.1em
rounded:
  none: 0px
  sm: 4px
  md: 6px
  lg: 8px
  xl: 10px
  full: 9999px
spacing:
  xxs: 2px
  xs: 4px
  sm: 6px
  md: 8px
  lg: 10px
  xl: 14px
  xxl: 18px
  rail-width: 260px
  inspector-width: 480px
  bottom-panel-height: 360px
  stream-padding: 40px
  width-wide: 1240px
  width-mid: 1020px
  width-narrow: 840px
components:
  window:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.xl}"
  title-bar:
    backgroundColor: "{colors.surface-panel}"
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.tab}"
  session-tab:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.tab}"
    rounded: "{rounded.md}"
  session-tab-active:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.on-surface}"
  status-badge:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
  status-badge-running:
    textColor: "{colors.primary}"
  status-badge-approval:
    textColor: "{colors.warning}"
  status-badge-failed:
    textColor: "{colors.error}"
  project-rail:
    backgroundColor: "{colors.surface-panel}"
    textColor: "{colors.on-surface-muted}"
    width: "{spacing.rail-width}"
  rail-heading:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.label-section}"
  rail-item-active:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.on-surface}"
  message-user:
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
  message-agent:
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
  message-author:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.label-inline}"
  reasoning:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.body-sm}"
  tool-row:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.body-sm}"
  subagent-card:
    backgroundColor: "{colors.surface-panel}"
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
  approval-card:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.lg}"
  approval-card-title:
    textColor: "{colors.on-surface}"
    typography: "{typography.label-inline}"
  failure-banner:
    textColor: "{colors.error}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
  view-only-notice:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
  composer:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.on-surface}"
    rounded: 18px
    padding: 12px 12px 8px
  composer-pill:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
  composer-pill-mode:
    textColor: "{colors.primary}"
  button:
    backgroundColor: "{colors.surface-panel}"
    textColor: "{colors.on-surface}"
    typography: "{typography.meta}"
    rounded: "{rounded.md}"
  button-allow:
    textColor: "{colors.on-surface}"
  button-reject:
    textColor: "{colors.on-surface}"
  inspector:
    backgroundColor: "{colors.surface-panel}"
    width: "{spacing.inspector-width}"
  inspector-tab:
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.label-inline}"
    rounded: "{rounded.md}"
  inspector-tab-active:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.on-surface}"
  touched-chip:
    textColor: "{colors.primary}"
    rounded: "{rounded.sm}"
  diff:
    typography: "{typography.code-sm}"
    rounded: "{rounded.lg}"
  diff-line-add:
    backgroundColor: "{colors.diff-add}"
    textColor: "{colors.success}"
  diff-line-del:
    backgroundColor: "{colors.diff-del}"
    textColor: "{colors.error}"
  diff-hunk:
    backgroundColor: "{colors.surface-panel}"
    textColor: "{colors.mention}"
  bottom-panel:
    backgroundColor: "{colors.surface-elevated}"
    height: "{spacing.bottom-panel-height}"
  terminal:
    textColor: "{colors.on-surface}"
    typography: "{typography.code-sm}"
  browser-address:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
  browser-viewport:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
  command-palette:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.xl}"
    width: 520px
  palette-row-selected:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.on-surface}"
  toast:
    backgroundColor: "{colors.surface-elevated}"
    textColor: "{colors.on-surface}"
    typography: "{typography.tab}"
    rounded: "{rounded.lg}"
  divider:
    backgroundColor: "{colors.stroke}"
    height: 1px
  divider-soft:
    backgroundColor: "{colors.stroke-soft}"
    height: 1px
  skill-name:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.skill}"
  markdown-heading:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.heading}"
  window-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.on-surface-light}"
  panel-light:
    backgroundColor: "{colors.surface-panel-light}"
    textColor: "{colors.on-surface-muted-light}"
  elevated-light:
    backgroundColor: "{colors.surface-elevated-light}"
    textColor: "{colors.on-surface-muted-light}"
  divider-light:
    backgroundColor: "{colors.stroke-light}"
    height: 1px
  divider-soft-light:
    backgroundColor: "{colors.stroke-soft-light}"
    height: 1px
  rail-item-active-light:
    backgroundColor: "{colors.primary-soft-light}"
    textColor: "{colors.on-surface-light}"
  composer-pill-mode-light:
    backgroundColor: "{colors.surface-panel-light}"
    textColor: "{colors.primary-light}"
  status-badge-running-light:
    backgroundColor: "{colors.surface-panel-light}"
    textColor: "{colors.primary-light}"
  status-badge-failed-light:
    backgroundColor: "{colors.surface-panel-light}"
    textColor: "{colors.error-light}"
  approval-card-title-light:
    backgroundColor: "{colors.surface-elevated-light}"
    textColor: "{colors.on-surface-light}"
  skill-name-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.skill-light}"
  mention-light:
    backgroundColor: "{colors.surface-panel-light}"
    textColor: "{colors.mention-light}"
  markdown-heading-light:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.heading-light}"
  diff-line-add-light:
    backgroundColor: "{colors.diff-add-light}"
    textColor: "{colors.success-light}"
  diff-line-del-light:
    backgroundColor: "{colors.diff-del-light}"
    textColor: "{colors.error-light}"
---

# Nanocoder Desktop design

How Nanocoder Desktop looks. Behaviour, authority and accessibility requirements remain in [`planning/`](planning/index.md).

- Status: Approved by the user as designer, 31 October 2026 (`DEC-40`). Where the approved mockup and this file disagreed, the mockup won and this file was updated (`DEC-41`).
- Last updated: 2026-11-25
- Source: [UI exploration][mockup], revision 4, main direction only. Alternatives and anything labelled new idea or later are not implementation scope.
- Format: [DESIGN.md alpha][spec]. Front-matter tokens are normative; generated CSS is never edited by hand.

## Overview

One quiet project workspace, with the conversation at its centre. The official coloured Nano Collective logo is bundled locally, unchanged. Appearance sets body and code fonts independently; the logo is artwork, not a recreated wordmark.

Navigation is compact, reading is comfortable, and secondary work surfaces open only when useful. Nanocoder owns messages, tools, modes and approval options. The desktop never invents activity, context use or capabilities to fill a design.

## Colors

Dark surfaces, ink and strokes are neutral black and grey, with equal RGB channels. The light palette is white with near-black ink and neutral greys. Blue is the single interactive accent, not a decorative second status colour.

| Role | Dark | Light | Used for |
|---|---|---|---|
| `surface` | `#161616` | `#ffffff` | Window and conversation. |
| `surface-panel` | `#1d1d1d` | `#fafafa` | Composer, cards and workbench. |
| `surface-elevated` | `#262626` | `#f0f0f0` | Dialogs, menus and raised controls. |
| `on-surface` | `#e6e6e6` | `#0a0a0a` | Primary text. |
| `on-surface-muted` | `#a8a8a8` | `#525252` | Secondary text and labels. |
| `stroke` / `stroke-soft` | `#e6e6e626` / `#e6e6e614` | `#0a0a0a1f` / `#0a0a0a0f` | Hairline edges and row dividers. |
| `primary` | `#7aa2f7` | `#0000ee` | Selection, focus, mode, links, ready send and the running dot. |
| `primary-soft` | `#202a3b` | `#e6e9fd` | Selected rows. |
| `success` | `#9ece6a` | `#28633d` | Reported success, ready markers and allow borders. |
| `error` | `#f7768e` | `#a1284c` | Failure, stop and reject borders. |
| `warning` | `#e0af68` | `#76510b` | Approval markers and borders. |
| `skill` | `#e0af68` | `#76510b` | Skill labels. |
| `mention` | `#7aa2f7` | `#185b7b` | Reported resource references. Dark links use the same blue accent. |
| `heading` | `#7aa2f7` | `#0000ee` | Heading accent, sparingly. |
| `diff-add` / `diff-del` | `#202020` / `#242424` | `#dfede3` / `#f4e0e7` | Later read-only review surfaces. |

Every state has a glyph and word. Success, warning and error are reserved for results, not decoration. Selected text uses primary ink; muted text is never faded through opacity. Allow and reject actions keep their semantic colour on the border and marker, while their label uses on-surface ink, which passes contrast on every panel.

### Known contrast gaps

| Pairing | Theme | Ratio |
|---|---|---|
| None in the approved pairing inventory | both | All at least 4.5:1 |

The twelve previous exceptions are retired. Tests check semantic colours on window, panel and elevated backgrounds, selected text, reading text and rendered controls. The 55% key-hint style is retired: key hints use muted ink at full opacity. Disabled controls keep readable ink and explain the refusal locally. Future rendered pairings must pass AA, rather than inheriting an exception from the old palette.

## Typography

Body defaults to SF Pro on Apple platforms and bundled Inter elsewhere. Code defaults to Fira Code. Appearance choices load locally. Code disables ligatures.

| Token | Size and line height | Used for |
|---|---|---|
| `body-md` | 15px / 1.8 | Agent/user reading text and composer input. |
| `body-sm` | 13px / 1.8 | Tool detail, reasoning, cards and notices. |
| `tab` | 13px / 1.8 | Chrome, menu rows and toasts. |
| `code-sm` | 13px / 1.6 | Reported code and tool output. |
| `meta` | 12px / 1.6 | Actions and supporting copy. |
| `caption` | 12px / 1.6 | Sidebar rows, badges and composer controls. |
| `label-section` | 11px / 1.6 | Compact sidebar group labels. |
| `label-inline` | 12px / 1.6 | Authors and small section labels. |

Chat headings may step up to 18px. The centred first action uses a 29px heading. Product copy is lowercase except Nanocoder, paths, commands and model names, which retain their real spelling. Use a middle dot to separate facts. British spelling applies.

## Layout

A compact full-height sidebar beside the conversation canvas. The title bar belongs to the canvas, not above the sidebar. No static session tabs, empty inspector or unfinished-feature placeholders.

- The sidebar groups threads under their project. Its disclosure toggles the thread list. The project menu offers New thread, Show files, Import saved sessions and Manage projects. New thread focuses a local composer. Sending the first message starts the session.
- The header shows the project, active thread, turn state and command palette. Thread details, the terminal drawer and the right workbench use named icon buttons. Files, Review and Browser are tabs inside the workbench. Settings contains Appearance and Runtime.
- The transcript scrolls above the docked composer. The composer and approval shelf use 24px side insets and a maximum width of 1120px. The transcript uses a maximum width of 1088px. Assistant prose wraps at 78ch and short user messages fit their contents against the right edge.
- Empty workspace: a centred useful first action, choose a folder. After opening a new thread, centre the draft composer at up to 672px wide until there is conversation content. Never invent prompt starters.
- Files, Review and Browser share the right workbench. In a split, the workbench toolbar aligns with the top of the chat title bar. A 5px gutter surrounds the canvas and separates the two full-height surfaces. Both use 10px corners. A split requires 420px for chat and 280px for the workbench. At 840px and below, or whenever the current sidebar makes that split too narrow, the workbench takes the conversation canvas and offers Back to chat.
- The terminal opens beneath chat and shares its column with the composer. An open browser preview keeps the full height of the adjacent workbench. Opening Terminal during workbench takeover reveals the chat column.

Reference sidebar widths are 260px wide, 232px at 1050 and 212px at 840. The sidebar, the right workbench and the bottom terminal can each be resized by dragging their inner edge or with the arrow keys on that edge (a labelled separator); double-click or Enter restores the default, and the chosen sizes are kept on this device only. The sidebar stays between 180px and 420px, the workbench opens at 45% of the space beside the sidebar after reserving the gutters (720px at most) and leaves at least 420px for the conversation, and the bottom panel stays between 160px and three quarters of the window. A saved size outside these limits is brought back inside them. Reading-region horizontal padding is 40px, 30px and 24px. Do not squeeze three reading surfaces together at narrow widths. The window cannot be made narrower than 640px, because below about 560px the header actions leave it. A long project name is cut with an ellipsis in the header.

Files search opens inside the workbench. Review expands the selected diff beneath its file row. Changed lines appear first. Disclosures hold the repository details and Git headers, and Find can reveal a matching header. Browser navigation and profile choice use the native view owned by the main process.

## Elevation & Depth

Flat tonal surfaces and hairlines. Cards use panel; dialogs use elevated. Only overlays cast shadows. Light floating dialogs dim the workspace using a 29% neutral overlay. The dark appearance retains its surface scrim. Avoid colour transitions on theme changes so text and its background change together.

## Shapes

Small control radii, comfortable message and composer radii. User messages have a panel fill, a 12px rounded shape and a small lower-right corner, inset from the left. The selected thread uses a primary-soft fill with no side rule; other rows show an elevated fill on hover. View-only notices have dashed borders. Overlay corners are 15px.

## Components

### Sidebar and header

The project row exposes its full root to assistive technology. Manage projects opens the recent folders dialog, including actions for adding or relocating a project. Thread actions belong to the active project and explain busy refusals.

The header emphasises the active thread title and places its actions behind an adjacent horizontal ellipsis. Related controls use the same icons in the header, settings and command palette. The header also shows the thread’s turn state. Runtime in Settings reports the selected project’s connection, independently of the current turn. A process error exposes recovery actions.

### Conversation

User messages are inset panel bubbles. Agent text is unboxed with a quiet author label. Finished reasoning is folded but inspectable. Routine completed tool calls keep their ordered summary and fold details. Running reasoning stays visible; failed tools stay open with their reported result. Do not invent elapsed time, depth or usage.

Message times are live only. A user message shows the moment it was sent, and an agent message shows the moment its first reply chunk arrived, both held in memory for the open session. Replayed history and restarted sessions show no time, because Nanocoder does not report one and the desktop never saves message times. The day label takes its time from the first timed item. Untimed history shows no time, with the title "times are not saved in Nanocoder history".

Subagents use flat panel cards with reported task/state and truthful unknown values. The only stop action stops the whole owning turn, with its refusal and busy states unchanged. No child transcript tree or per-child cancellation.

The transcript scrolls without a visible track in ordinary color modes. Code, file previews and diffs retain narrow draggable handles when content overflows. System scrollbars take precedence in forced-colors mode.

The sidebar footer opens Usage for the selected conversation. Counts describe the loaded transcript; context, token breakdowns and costs appear only when available. Shortcuts remain in Settings. An idle conversation leaves the header status area empty.

### Approval shelf

The permission sheet names the action and shows its source, effect and the options Nanocoder offered. Keep one decision prominent, keep the draft available, and make the queued requests discoverable. Keyboard selection, confirmation and the return to the composer belong to the current request. Failed answers remain visible.

A question offers only provided choices, no invented free-text reply. The desktop recognises a question from the exact shape Nanocoder uses for `ask_user`: the same tool call announced this turn, matching question and option names, and `answer-N` option ids. It shows that question in the question dialog, titled "Nanocoder needs a choice", with each offered option as a numbered button. Closing that dialog does not answer it. The question collapses to the approval shelf above the composer and stays pending until the user chooses an offered option there or the turn is cancelled. A request that does not match that shape keeps the approval shelf.

### Composer

The composer uses the elevated surface, 18px corners, a 15px input and a blue focus border. Attached files and pages sit beside the draft. Their chips provide visible confirmation whenever the draft is in view. That border is the only focus mark while typing: the input draws no inner ring. Send is a round button with an arrow icon, filled primary when ready. Compact model/mode controls below the input, with send aligned right. Model, mode and browser profile choices use one custom dropdown: a combobox button with a listbox that opens above the composer, keyboard-driven (arrows, Home, End, Enter, Space, Escape, and typing the start of an option's name to move to it, which opens a closed list on the match without changing the value), with the active option on a primary-soft fill and the selected one in primary ink. Model applies to the whole project; mode changes only between turns; yolo needs native consent and is never restored or a default. State refusals appear beside the locked control. Drafts remain editable and unqueued where allowed.

When Nanocoder reports context use, one read-only indicator beside Send shows the percentage. Its tooltip and accessible value give the exact token counts. Helper text uses readable muted ink. Disabled input is not faded to unreadable opacity.

### First launch and recovery

The welcome screen shows the official logo as a square tile with 3px corners on its own white ground, with no frame, shadow or caption on the tile. The first action is choose a project, not runtime paths. Recents show exact project identity and missing-folder locate. Trust stays native and cancel-default, with the bounded launch summary. Saved-session import remains explicit metadata only, with no selection, resume or draft side effect.

Failure keeps draft and thread identity, with retry and reviewed diagnostics. View-only shows metadata and why history is missing, with new-thread/remove actions and no composer or invented transcript. Diagnostics uses the exact main-captured redacted snapshot, a native destination and no upload.

### Overlays and dialogs

One shared elevated shell with readable target and consequence. Trap keyboard focus; Escape/dismiss returns to the original opener even when another dialog replaces it. Rename supports Enter and Escape. Native trust, yolo, history deletion and diagnostics review retain their existing safe defaults and main-process authority.

Projects, Archive and Remove use the shared dialog shell.

- Manage projects opens recent folders, marks the selected project and offers actions to locate a missing folder or add a project.
- Archive: "archive this thread?", with the thread title and root. It says the desktop row moves to archived threads, can be unarchived, and does not change Nanocoder history. Cancel holds initial focus, and Escape cancels.
- Remove from desktop: "remove this thread from desktop?", with the thread title and root. It says only desktop metadata is removed and Nanocoder's chat history stays where it is. Cancel holds initial focus, and Escape cancels.

Archive and remove return focus to the opener when they close. Delete chat history keeps its separate native confirmation and its existing safe default.

The command palette has one search field, a scrollable results list and an explicit empty state. The active result follows keyboard or pointer input. Shortcuts use the shared dialog shell. Workspace notifications use a row directly below the header so Undo, the composer, Review actions and the native browser can remain visible together. The row takes up space while a notice is visible. Dialogs keep their own notification region. Notifications preserve keyboard focus.

### Workbench and terminal

Diffs use signed counts and semantic markers alongside colour. Review comments attach the selected range to the next message. The terminal shows user shell output separately from commands reported by the agent.

## Iconography

Words first. Where an icon earns its place (send, new thread, archived, import, runtime details, shortcuts, dialog close, browser back, forward and reload, file tree chevrons), it is a Lucide line icon at 1.75 stroke, bundled locally as inline SVG, in current text colour, never an icon font, and always beside a word or behind an accessible name. Decorative text glyphs are retired; coloured state dots stay. Header actions (Thread details, Terminal and Workbench) are labelled icon buttons with an elevated fill on hover and while their panel is open. Focus is one 2px primary ring, 1px from the control, shown for keyboard focus only; a control never draws a second ring inside a focused container. Disabled controls keep a solid border. The untouched official coloured logo is the only image in the M1 chrome, served locally under the existing CSP.

## Motion

Only live activity moves: spinner 1.1s, cursor 1s, approval pulse 2.2s. Reduced motion stops them. Theme changes are instant. Toasts never take focus.

## Do's and Don'ts

- Keep one blue interactive accent, neutral dark surfaces and semantic result colours.
- Keep reading text larger than navigation.
- Keep the outstanding decision and composer together.
- Fold routine finished detail, never failures.
- Explain unavailable actions without inventing capabilities.
- Never load fonts, images or styles remotely.
- Never build alternatives, new ideas, or later features as part of M1.

## Open design questions

Forced colours and native screen-reader acceptance still require platform QA. The designer-approved palette, logo and main layout are settled for this implementation. No claim of native-dialog capture or full production accessibility certification follows from static mockup evidence.

## Sources

- [UI exploration][mockup], revision 4, approved by the user as designer on 31 October 2026.
- [Brand guidelines][brand]. The coloured logo is the original Nano Collective GitHub avatar, bundled unchanged.
- [`planning/decisions.md`](planning/decisions.md), `DEC-36`, `DEC-40` and `DEC-41`.

[mockup]: https://bubbles.adityalogs.xyz/o/nanocoder-desktop-ui-explore/
[spec]: https://github.com/google-labs-code/design.md/blob/main/docs/spec.md
[brand]: https://docs.nanocollective.org/collective/organisation/brand
