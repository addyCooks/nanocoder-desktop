---
title: Working in a project
description: Prepare a prompt, follow a run and compare changes
sidebar_order: 4
---

# Working in a project

Click a folder icon or name in **Projects** to browse its chats while keeping your current conversation and draft open. Choose a chat to switch to it, or use **New thread** beside the folder to start one there.

## Prepare a prompt

In either chat, use **+** to attach a project file or pick a picture. You can also paste an image or drop one into the main composer. In the browser options, **Annotate** captures the visible page. Select an attached image to edit it again. **Save changes** replaces that copy in the draft. **Cancel** keeps the previous version. The original file stays untouched.

In **Markup**, click to circle a detail, drag a box, draw or point with an arrow. **Comment** adds numbered pins. Click the image and type a note for each pin. **Remove BG** clears matching colours along the edges. Click a colour to select a connected area instead. **Erase** brushes pixels to transparency. **Resize** keeps the aspect ratio, up to 2,048 pixels on the longest side. Use Undo and Redo to compare changes.

The editor works locally. Check the whole image before sending. The model receives the flattened still image and comments with pin positions. Animated images use one frame.

On a supported Mac with macOS 26 or later, use the microphone in either chat to dictate in English. Hold the microphone or hold Space while it has focus for push-to-talk. Review the draft before sending. Escape discards a recording. Add technical terms in **Settings > Appearance**.

Choose a provider beside the model in either chat. If the model supports reasoning effort, open **Effort** at the bottom of the model list.

Choose **+ Add provider** from the provider list, or directly from the composer when no providers are configured. Search for a preset, enter its API key and confirm **Add provider**. Presets use the same defaults as the CLI. **Choose models** lets you change the defaults.

For **Custom Provider**, enter a name, an HTTPS or local HTTP address and the API type. If the template has no default model, or you want a different one, use **Find models** or type an ID and press **Enter**. Paste several IDs separated by commas or line breaks. Select the cross on a tag to remove it. Discovery asks for confirmation before connecting. Choose the first model at **Review**, then confirm. A new draft switches to that model once Nanocoder confirms it. Existing conversations keep their model.

When you confirm **Add provider** with an API key, Nanocoder tests the first selected model with one short request. This may count towards usage. The test sends no project files or conversation history. If it fails, your selections stay in the form so you can correct the key, endpoint or model and try again. Nothing is saved until the check succeeds.

Save settings for all projects or just this project. A project endpoint changes the folder fingerprint, so you may need to confirm trust again. A pasted key stays in memory and the provider lasts until Nanocoder stops. For a persistent connection, use a supported environment key available to Nanocoder. Sign in through the CLI first for providers that use account login. Older versions may offer presets or terminal instructions.

Browser tabs follow the page title and site icon. If the page has no title, the tab shows its hostname. The address bar shows the full address.

## Follow a conversation

The activity strip shows what Nanocoder reports during a turn. A pause may mean an approval or answer is needed. Context usage appears when the runtime supplies it.

After two prompts, hover over the marks along the left of the conversation to preview each exchange. Click to jump. With the timeline focused, use the arrow keys to move, Enter to jump and Tab to reach the bookmark. Bookmarks last until reload or quit.

Use **Thread details** to search loaded messages or branch from an earlier prompt into an editable draft. When a checkpoint is available, compare the earlier version with the current text file before confirming a restore. Restoring one file keeps the conversation intact.

## Run a plan or compare two approaches

Open **Tasks and activity** in the sidebar to review a plan, choose a start time and approve a run. Scheduled runs require the app to stay open. Plans, project notes and the activity inbox clear on reload or quit. Check the inbox for requests that need your attention.

To compare two approaches, create a worktree under **Review > Git actions**. Open and trust both project folders. In **Tasks and activity > Compare worktrees**, choose **Find worktrees**, review the two paths and model choices, then send one prompt to both. Both runs can use provider credits and change files. Each has its own working directory and approvals. The checkouts share Git history.

## Stage part of a file

Open a changed text file in **Review**. If you see **Agent changes**, choose **Every change** to see your own edits too. Select a changed line and use Shift with the arrow keys or Shift-click to extend the selection within one block of changes. For a replacement, include both the removed and added lines.

Choose **Stage selected lines** and check the confirmation. To undo the staging, select those lines in **Staged** and choose **Unstage selected lines**. Both actions keep your edits on disk. If the diff changes while you review it, refresh and select the lines again.

**Git actions** lets you stage an entire file and commit locally. Copying a push command leaves it on the clipboard for review. Run it yourself in the intended checkout to publish. Pull requests and checks open on GitHub.

## Open a remote shell

Stop the current terminal and choose **Remote shell** in terminal options. Check the SSH destination or Docker container and the command before connecting. Only the terminal changes destination. File browsing and chat still use the local project.
