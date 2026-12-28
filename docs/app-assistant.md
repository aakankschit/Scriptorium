# The assistant in the window

The pane at the window's right edge is a chat about the open paper with the assistant you choose. It sits beside the preview and the reply so the rendered paper or your responses stay in view while you talk.

Use **Assistant › Show or Hide Assistant** or the spark button to open the pane.

## Choose an assistant and an agent

The **assistant** is the program you connect to Scriptorium. The **agent** is a reusable set of instructions for a task. For example, the same read-only Methods Reviewer can run with ChatGPT through Codex or with Claude Code.

1. [Set up an assistant](install.md#assistants-in-the-window), then click the provider name or logo to choose a model and effort level.
2. Click the current agent’s name below the model picker to switch between writing, coding and review. An agent with a preferred assistant selects it automatically. You can change that choice.
3. Choose **Manage agents & rules…** to customize instructions, preview the context or add a writing ruleset. [Follow the custom agent guide](custom-agents.md).

The agent picker, parallel chats and independent reviews described here require a [build from `main`](development.md#build-and-run). The v0.4.0 installers support [choosing an assistant](#choosing-an-assistant).

## Asking questions and editing in place

A new conversation offers shortcuts such as **Tighten the writing** or **Explain this block**. Each adds an editable request to the message box and keeps any draft you’ve started. Press Enter or click the up arrow to send.

Ask questions and request changes in the same conversation. Switching agents on the same assistant keeps the transcript and your unsent message. The new role starts with its own permissions and up to 40 recent messages (32,000 characters). Choosing another provider, including through an agent’s default, starts a fresh conversation.

- **Prose.** Select a passage and ask the General Assistant or Scientific Drafter to revise it. The drafter always shows the proposed edit for approval.
- **Code.** Click **Edit** beside a Quarto block to focus the Coding Agent, or pick a block by label, language and line numbers above the message box. Select a few lines for a smaller change. For example, ask “Add error bars to this plot and keep the axes unchanged.” You can also name a script in your request.
- **Review replies.** Use **Draft with …** on a reply row to propose wording. The app records the response when you agree.

In **Ask first**, inspect changes to prose or code in the editor and chat. Red marks deletions and green marks additions. The rendered preview keeps the saved wording until you **Accept** the change. Choose **Reject** to leave the file unchanged. Choose **PDF diff** on a completed turn to compare the rendered paper with its state just before that turn. This includes later edits. Use **Undo** to take the turn’s changes back.

If the latest reply contains a Python, R or Julia snippet, select the lines to replace or place the cursor in a matching Quarto block. Choose **Review selection replacement** or **Review block replacement** below the snippet. Check the diff, then choose **Replace selection** or **Replace block**. This changes the open editor buffer and keeps the block’s fences and options. Save or undo the change in the editor. It does not run the code.

The app starts the selected assistant in the paper’s folder. Each assistant uses its own sign-in or local setup. [Connection details](#choosing-an-assistant) vary by assistant.

## Running up to four chats

Click the pencil-in-a-square **New chat** button at the top of the pane or choose **Assistant › New Chat** in the menu. The paper chat stays open alongside up to three private chats. Pick an assistant, model and writing agent in each new chat before sending the first message. Each chat has its own conversation, unsent message, approval mode and **Stop** button. An answer or approval in one chat goes only to that chat.

Two chats stack in the assistant pane so you can still use the editor, manuscript preview and comments. Choose **Expand** to see the chats side by side across the window. **Dock chats** brings both back to the sidebar. **Focus** gives one chat the whole sidebar, and **All chats** brings the others back.

Showing three or four chats hides the preview and puts the chat grid beside the source editor. **Show preview** or the preview button in the title bar brings the document back and focuses the paper chat. Your other chats keep running with their drafts intact. Choose **All chats** to return to the grid. Dropping back to two chats restores the previous preview setting. The status bar reports pending requests and unread answers.

The paper chat can edit the paper directly. On the first message, each private chat gets a separate working folder with copies of the saved text sources. Save recent edits first. The copy excludes Git history, hidden files, linked files, binary files, the review ledger and files larger than 2 MiB. It stays at its own version during follow-ups. A working folder isolates ordinary edits, but it cannot confine a shell command. Review requests for access outside that folder carefully.

In a private chat, accepting an edit changes only its copy. Choose **Review … draft changes** to compare files, then **Apply to paper** or **Delete from paper** for each file you want to change. Save open edits and wait for the paper chat to finish first. If the file has changed since the copy was made, Scriptorium blocks the overwrite. Copy the proposal and merge the changes in the editor. Applied changes have an **Undo** card.

### Resuming your chats

You can close the window or quit Scriptorium with all four chats open. Reopen the same paper in the same app profile to resume them. Each chat keeps its transcript, unsent text, assistant, writing agent and approval mode. The window restores all chats or the chat you were focused on. A pair reopens in the sidebar. Private chats also keep their working copies and unapplied changes. Scriptorium checks for conflicting edits to the paper when you return.

Send a follow-up when you’re ready to continue. A restart leaves interrupted turns stopped, expires pending approvals and puts queued messages back in the message box for review. Background reviews end when you close the window.

If Gemini can’t load its original session, Scriptorium includes up to 40 recent messages from that chat (32,000 characters total) with your next message. Each running chat uses the selected provider’s quota or API credit.

**Close chat** asks you to confirm before removing that private chat’s local history and copy and freeing its slot. Changes you already applied to the paper stay in place. Closing the app keeps the chats.

Scriptorium saves chat history and draft files under `chat-workspaces` in your local app profile, outside the paper and its Git history. These files can contain manuscript text and tool results. Scriptorium does not encrypt them separately. Providers may also keep their own session records.

## Running parallel reviews

Open **Reviews** in the chat and choose **New review…**. Select a reviewer, describe what to check and choose **Run review**. The app saves edited files first. Uncheck **Include editor context** to omit the cursor, selection and current comment. The reviewer can still read the paper’s files.

Up to four read-only reviews can run in the background. Each uses the selected provider’s quota or API credit. The paper conversation and pending approvals stay visible. **Back to chat** restores your unsent chat message.

Expand a review to read the findings or inspect tool calls. Choose **Use in chat** to add the suggestions to your draft, then revise the request and send it to an editing agent. **Stop** ends only that review. **Reuse prompt** lets you revise a request before running it again.

## Choosing an assistant

Use the button at the top of the pane to choose the assistant, model and effort.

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

Selections include their exact start and end positions. In a Python, R or Julia block, the message includes numbered code and a separate setup block when available. Outside a block the Coding Agent gets a list of up to 40 cell locations in the current Quarto file. It omits selected manuscript prose.

Scriptorium checks the Coding Agent’s structured Quarto edits against the existing executable blocks. Use a writing agent to change surrounding prose or move blocks. The block check does not restrict what a shell command can do. Review command requests carefully.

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
- **ChatGPT and local models.** Codex goes ahead inside its sandbox (writing only in the paper's folder, off the network) and asks before stepping outside. It can delete a file of the paper without asking. With a code-only agent, Scriptorium asks Codex to submit patches for scope checks even in Auto, so some commands may still require approval.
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
