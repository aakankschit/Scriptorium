# The assistant in the window

The pane at the window's right edge is a chat about the open paper with the assistant you choose. It sits beside the preview and the reply so the rendered paper or your responses stay in view while you talk.

Use **Assistant › Show or Hide Assistant** or the spark button to open the pane.

## Choose an assistant and an agent

The **assistant** is the program you connect to Scriptorium. The **agent** is a reusable set of instructions for a task. For example, the same read-only Methods Reviewer can run with ChatGPT through Codex or with Claude Code.

1. [Set up an assistant](install.md#assistants-in-the-window), then select it and a model in the top menu.
2. Open **Agent** beneath it to choose a role. An agent with a preferred assistant selects it automatically. You can change that choice.
3. Choose **Agents…** to customize instructions, preview the context or add a writing ruleset. [Follow the custom agent guide](custom-agents.md).

The agent picker, parallel chats and independent reviews described here require a [build from `main`](development.md#build-and-run). The v0.4.0 installers support [choosing an assistant](#choosing-an-assistant).

## What the assistant can work on

The paper chat works on the same files you do.

- prose and figure cells in `.qmd` files (as edits that wait for you or apply at once, as you choose)
- responses in the review ledger (**Draft with …** on a row of the reply asks it to propose one, recorded only when you agree)

The app starts the selected assistant in the paper’s folder. Each assistant uses its own sign-in or local setup. [Connection details](#choosing-an-assistant) vary by assistant.

## Running up to four chats

Choose **New chat** in the pane or **Assistant › New Chat** in the menu. The paper chat stays open alongside up to three private chats. Pick an assistant, model and writing agent in each new chat before sending the first message. Each chat has its own conversation, unsent message, approval mode and **Stop** button. An answer or approval in one chat goes only to that chat.

**Focus** puts one conversation beside the editor. **All chats** returns to the grid. **Back to paper** brings the original chat and editor into view while the other chats keep running. A status button at the bottom of the window reports pending requests and unread answers.

The paper chat can edit the paper directly. On the first message, each private chat gets a separate working folder with copies of the saved text sources. Save recent edits first. The copy excludes Git history, hidden files, linked files, binary files, the review ledger and files larger than 2 MiB. It stays at its own version during follow-ups. A working folder isolates ordinary edits, but it cannot confine a shell command. Review requests for access outside that folder carefully.

In a private chat, accepting an edit changes only its copy. Choose **Review … draft changes** to compare files, then **Apply to paper** or **Delete from paper** for each file you want to change. Save open edits and wait for the paper chat to finish first. If the file has changed since the copy was made, Scriptorium blocks the overwrite. Copy the proposal and merge the changes in the editor. Applied changes have an **Undo** card.

### Resuming your chats

You can close the window or quit Scriptorium with all four chats open. Reopen the same paper in the same app profile to resume them. Each chat keeps its transcript, unsent text, assistant, writing agent and approval mode. The window restores the grid or the chat you were focused on. Private chats also keep their working copies and unapplied changes. Scriptorium checks for conflicting edits to the paper when you return.

Send a follow-up when you’re ready to continue. A restart leaves interrupted turns stopped, expires pending approvals and puts queued messages back in the message box for review. Separate review runs in **Agents** end when you close the window.

If Gemini can’t load its original session, Scriptorium includes up to 40 recent messages from that chat (32,000 characters total) with your next message. Each running chat uses the selected provider’s quota or API credit.

**Close chat** asks you to confirm before removing that private chat’s local history and copy and freeing its slot. Changes you already applied to the paper stay in place. Closing the app keeps the chats.

Scriptorium saves chat history and draft files under `chat-workspaces` in your local app profile, outside the paper and its Git history. These files can contain manuscript text and tool results. Scriptorium does not encrypt them separately. Providers may also keep their own session records.

## Running parallel reviews

Choose **Agent runs** beside the main chat. Select a writing agent, describe what to check and choose **Run review**. The app saves edited files first. Uncheck **Include editor context** to leave the cursor, selection and current comment out of the prompt. The agent can still read the paper's files.

Use **New review…** to start up to four reviews per window. Each runs separately on the selected assistant and uses that provider's quota or API credit. A review is a single read-only request. Keep edits and multi-stage workflows in the main chat. Its draft and pending approvals stay in place while you check reviews.

Expand a run to read the answer or inspect tool calls. **Stop** ends only that run. **Reuse prompt** lets you revise a request before running it again. Copy any results you want to keep before closing the window or opening a different paper.

## Choosing an assistant

The button at the top of the tab says who you are talking to, on which model, and how hard it thinks, and opens those three choices.

| Assistant | Runs through | Signed in with |
|---|---|---|
| Claude | Claude Code, which comes inside the app | the sign-in Claude Code has on this computer (your Claude plan), or an Anthropic API key |
| ChatGPT | Codex (`codex app-server`) | `codex login`, with your ChatGPT plan |
| Gemini | Antigravity (`agy acp`, the Agent Client Protocol) | `agy`, with your Google account |
| On this Mac / On this PC | Codex, pointed at Ollama | nothing: the model runs here and nothing leaves the computer |

The app shows how to install or sign in to a missing or signed-out CLI. Select **Check again** after setup. Choosing another assistant starts a new chat. See [Assistant setup](install.md#4-assistants-in-the-window-agentic-clis).

### Model and effort

- **Models** are the ones each program says it has, under their own names, with the assistant's default first.
- **Effort** is how long the model thinks before it answers; the levels are the model's own, and **Auto** (where the program does not say what the default is) leaves it to the model.
- Both apply from the next message.

### How Claude signs in

*Sign-in and keys* (the gear) offers two ways:

- **Your Claude plan** uses the sign-in Claude Code already has; usage counts against that plan's limits.
- **An Anthropic API key** is charged to your Anthropic account for what it uses. The key is encrypted by Keychain on macOS or DPAPI on Windows, kept on this computer only, handed to Claude's process and to nothing else, and never shown again.

Either way, before a word is sent the app asks the process what it is running on, and stops a chat that would run on anything other than what you chose.

Claude Code's own executable comes inside the app (about 320 MB of its size), so the app does not depend on a `claude` installed elsewhere.

### A note on terms

Anthropic and OpenAI both allow you to run their agent under your own plan on your own computer, which is all this does. Both forbid an app from offering plan sign-in to other people, so a copy of this app given to someone else should use API keys, or their own installed programs and sign-ins.

## Context sent with each message

A message carries what you have in front of you: the file, the cursor's line, any selected text, and the review comment in hand. The chip above the message box shows it; its `✕` sends one message without it.

The paper chat saves edits before sending a message. Private chats use their own copies. Uncheck **Include editor context** to leave the current editor selection out of a private message.

## Approval modes

Choose a mode under the message box. The paper chat saves your preference for each assistant between launches. Private chats start with that preference and can change modes independently between messages. A pending request still needs an answer.

| Mode | What happens |
|---|---|
| **Ask first** | An edit is shown where it would land: the editor shows removed and added text with **Accept**, **Reject**, and **Back to the file** above it, and the chat shows the diff. Commands wait on a card with **Allow once**, **Always in this chat**, and **Deny…** (a denial can say why, and the assistant is told). |
| **Accept edits** | Edits to the paper's own files apply at once and appear as diffs in the chat. Commands that change something still wait on a card, as do edits to files outside the paper's folder (or through links out of it), dotfiles/dotfolders (`.git`, `.venv`, `.gitignore`), and the review ledger (changed only via `scriptorium`). |
| **Auto** | The actions that run automatically depend on the assistant. Gemini still asks before editing. |

### How Auto works per assistant

- **Claude.** Claude Code's auto mode checks each action itself, goes ahead with routine edits and commands, and asks when unsure.
- **ChatGPT and local models.** Codex goes ahead inside its sandbox (writing only in the paper's folder, off the network) and asks before stepping outside. It has no check for risk: it can delete a file of the paper without asking.
- **Gemini.** Scriptorium approves individual reads and searches within the working folder and recognized inspection commands such as `ls -la`, `cat manuscript.qmd`, `rg results sections`, `git status --short` and `head -n 20 manuscript.qmd | wc -l`. Edits, output redirection, commands that run project code and requests it cannot verify still need approval. Auto uses a single-use grant each time. It never chooses **Always in this chat** on your behalf.

### Defaults, fallbacks, and undo

- Gemini and Claude start in **Auto**. ChatGPT and local models start in **Accept edits**. An existing saved preference takes precedence. With a Claude model that Claude Code offers no check for, **Auto** is shown as unavailable and **Accept edits** is in force until a model that has one is chosen.
- If Claude Code does not take up a mode it was asked for, the chat says so and it goes on asking.
- Questions come as choices to click, with room for an answer of your own, in every mode. Gemini can approve a structured request to read or search the paper even in **Ask first**. A command or file request with missing or ambiguous details may still prompt.
- An edit made without asking is taken back like any other: the app records the paper before and after every turn in any mode, and **Undo** under the turn puts its files back (see [History and versions](history.md)).

## Working from a comment card

- **Ask …** starts a message about that comment.
- **Fix with …** asks the active agent to read the comment, propose a change and record the agreed response. With **General Assistant** and Claude Code, this uses the plugin’s review-walk skill. Other combinations receive the steps directly.

## Differences between assistants

### Only Claude

Your `CLAUDE.md`, skills, and plugins (the scriptorium plugin among them) apply to Claude as they do in a terminal, and Claude alone has the window's four tools: `editor_state`, `open_location`, `show_comment`, and `refresh_preview`.

The others work from the context each message carries. Codex and Antigravity run with their own configuration, hooks, and plugins.

### Local models

Any model Ollama has can be chosen, but an agent's instructions and tools are a lot for a small model: below about 7 billion parameters it tends never to answer, and the picker says so. One made for tool use (the ones Ollama recommends for coding agents) is the place to start.

## Streaming, queuing, cost, and chats

- Answers stream in; **Stop** ends the turn under way and keeps the chat.
- A message sent while the assistant is at work waits its turn.
- With an API key, the bar shows what the chat has cost so far as Claude Code estimates it; on a plan there is no price to show.
- **New chat** opens a separate conversation. Saved conversations reopen automatically. If the paper chat is empty and the provider has an earlier session for that paper, assistant and agent, choose **Go on with the last chat**. Opening a private chat leaves the paper chat intact.
