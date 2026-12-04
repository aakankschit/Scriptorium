# The assistant in the window

The pane at the window's right edge is a chat about the open paper with the assistant you choose. It sits beside the preview and the reply so the rendered paper or your responses stay in view while you talk.

Use **Assistant › Show or Hide Assistant** or the spark button to open the pane.

The assistant works on the same files you do:

- prose and figure cells in `.qmd` files (as edits that wait for you or apply at once, as you choose)
- responses in the review ledger (**Draft with …** on a row of the reply asks it to propose one, recorded only when you agree)

Each assistant is its maker's own command-line agent, started in the paper's folder and signed in by you in that program, so it runs on the plan you already pay for. The app starts the program and listens; it never sees or keeps the sign-in.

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

Unsaved edits are saved first, so the assistant reads what you see.

## Approval modes

The button under the message box names the mode and changes it. The choice is per assistant, takes hold at once in a chat under way (something already waiting still waits for its answer), and is kept between launches. It overrides whatever mode your own settings in those programs name.

| Mode | What happens |
|---|---|
| **Ask first** | An edit is shown where it would land: the editor shows removed and added text with **Accept**, **Reject**, and **Back to the file** above it, and the chat shows the diff. Commands wait on a card with **Allow once**, **Always in this chat**, and **Deny…** (a denial can say why, and the assistant is told). |
| **Accept edits** | Edits to the paper's own files apply at once and appear as diffs in the chat. Commands that change something still wait on a card, as do edits to files outside the paper's folder (or through links out of it), dotfiles/dotfolders (`.git`, `.venv`, `.gitignore`), and the review ledger (changed only via `scriptorium`). |
| **Auto** | The assistant's own program decides what is routine (behaviour differs by assistant, below). |

### How Auto works per assistant

- **Claude.** Claude Code's auto mode checks each action itself, goes ahead with routine edits and commands, and asks when unsure.
- **ChatGPT and local models.** Codex goes ahead inside its sandbox (writing only in the paper's folder, off the network) and asks before stepping outside. It has no check for risk: it can delete a file of the paper without asking.
- **Gemini.** Unavailable. Antigravity gives the app no check of its own to leave commands to, so the choice is shown as unavailable.

### Defaults, fallbacks, and undo

- Claude starts in **Auto** and the others in **Accept edits**. With a Claude model that Claude Code offers no check for, **Auto** is shown as unavailable and **Accept edits** is in force until a model that has one is chosen.
- If Claude Code does not take up a mode it was asked for, the chat says so and it goes on asking.
- Questions come as choices to click, with room for an answer of your own, in every mode. Reading files, `git status`/`diff`/`log`, and `scriptorium ledger show`/`list`/`summary` need no approval in any mode.
- An edit made without asking is taken back like any other: the app records the paper before and after every turn in any mode, and **Undo** under the turn puts its files back (see [History and versions](history.md)).

## Working from a comment card

- **Ask …** starts a message about that comment.
- **Fix with …** hands the comment over to be resolved: Claude through the review-walk skill, the others by being told the steps. Edits wait for you like any other.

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
- **New chat** starts over; the last chat about a paper with each assistant can be gone back to.
