---
title: Working in a project
description: Prepare a prompt, follow a run and compare changes
sidebar_order: 4
---

# Working in a project

## Prepare a prompt

In either chat, use **+** to attach a project file or pick a picture. You can also paste an image or drop one into the main composer. In the browser options, **Annotate** captures the visible page. Click a detail to circle it or drag a rectangle. The whole preview goes to the model when you send the prompt. Check the edges for sensitive information before attaching it. You can remove the attachment while editing.

On a supported Mac with macOS 26 or later, use the microphone in either chat to dictate in English. Hold the microphone or hold Space while it has focus for push-to-talk. Review the draft before sending. Escape discards a recording. Add technical terms in **Settings > Appearance**.

Choose a provider beside the model in either chat. Use **+ Add provider** to set up a preset, then choose a model from that provider. If the model supports reasoning effort, open **Effort** at the bottom of the model list.

## Follow a conversation

The activity strip shows what Nanocoder reports during a turn. A pause may mean an approval or answer is needed. Context usage appears when the runtime supplies it.

After two prompts, hover over the marks along the left of the conversation to preview each exchange. Click to jump. With the timeline focused, use the arrow keys to move, Enter to jump and Tab to reach the bookmark. Bookmarks last until reload or quit.

Use **Thread details** to search loaded messages or branch from an earlier prompt into an editable draft. When a checkpoint is available, compare the earlier version with the current text file before confirming a restore. Restoring one file keeps the conversation intact.

## Run a plan or compare two approaches

Open **Tasks and activity** in the sidebar to review a plan, choose a start time and approve a run. Scheduled runs require the app to stay open. Plans, project notes and the activity inbox clear on reload or quit. Check the inbox for requests that need your attention.

To compare two approaches, create a worktree under **Review > Git actions**. Open and trust both project folders. In **Tasks and activity > Compare worktrees**, choose **Find worktrees**, review the two paths and model choices, then send one prompt to both. Both runs can use provider credits and change files. Each has its own working directory and approvals. The checkouts share Git history.

Review the actual changes in each project. Git actions can stage files and commit locally. Copying a push command leaves it on the clipboard for review. Run it yourself in the intended checkout to publish. Pull requests and checks open on GitHub.

## Open a remote shell

Stop the current terminal and choose **Remote shell** in terminal options. Check the SSH destination or Docker container and the command before connecting. Only the terminal changes destination. File browsing and chat still use the local project.
