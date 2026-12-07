# Working with coauthors on GitHub

Coauthors comment on the paper from their own copy of Scriptorium. Each comment becomes an issue on GitHub, assigned to the person who should answer it. Versions travel between everyone through the same GitHub repository.

> **Not yet tried against real GitHub.** Every part of this was built and tested against a stand-in for GitHub, never against github.com. The Windows app has not been tried by hand either. Expect rough edges, and tell the author what you meet.

## What each person needs

- **Scriptorium**, installed from the [latest release](https://github.com/aakankschit/Scriptorium/releases/latest). Everyone installs their own copy.
- **A GitHub account** that can open the paper's repository. To send versions back, the account needs write access.
- **Issues turned on** for the repository (GitHub's default). Without them comments cannot be sent.
- **An assistant is optional.** Claude, ChatGPT, Gemini and local models each use their own person's sign-in, so a coauthor can comment without one.

## Sign in to GitHub

Do this once per computer.

1. Click **Sign in to GitHub** at the right of the status bar. (It reads **GitHub: @login** once you are in.)
2. In the **GitHub** window, click **Sign in to GitHub**.
3. Scriptorium shows a one-time code. Click **Copy**, then **Open GitHub**, and type the code in your browser.
4. Scriptorium says **Waiting for you to finish in the browser…** and finishes by itself. **Cancel** stops it.

What to know:

- You never type a password or paste a token into Scriptorium.
- The sign-in is kept by GitHub's own program (`gh`, bundled with the app) in the system keychain. Someone already signed in with `gh` on this computer is signed in already.
- The status bar says **GitHub unavailable** when `gh` is missing from this copy of the app.

### Sign out

Click **Sign out** beside your name in the **GitHub** window, then confirm with **Sign out of GitHub**. **Stay signed in** backs out.

- It signs out only the account shown.
- The sign-in is shared with `gh`, so the `gh` command in Terminal is signed out too.
- If GitHub has another account stored on this computer, you are then signed in as that one, and the window says so.
- Drafts and the paper stay as they are.
- Signing out needs a connection, because GitHub cancels the sign-in first. Offline, it fails with a sentence and you stay signed in.

In a terminal, `scriptorium github logout` does the same.

## Open a paper from GitHub

A coauthor starts here instead of **Open Paper…**.

1. Click **Open from GitHub…** on the start screen, or choose **File › Open from GitHub…**.
2. If you are not signed in, sign in as above. The window then reads **Reading your repositories…**.
3. Type in **Search by name or description** to narrow the list, and click the repository. Private ones are marked **Private**.
4. Under **Put it in**, click **Choose Folder…**. The window says where the paper will be made.
5. Click **Clone and Open**. A log shows what is being copied, and the paper opens when it is done.

A repository that is not set up for Scriptorium yet still opens, as a plain folder. **File › Set Up This Folder…** makes it a paper.

## Say who is who

In the **GitHub** window, under **Coauthors on GitHub**, link each coauthor to their GitHub login.

- Linked people show by name on cards and in the assign lists. Unlinked people show as their login.
- The link is saved in the paper's `scriptorium.toml`, so it travels with saved versions.
- The same window shows the repository, whether it is public or private, and whether you can send versions to it.

## Comment on a selection

1. In the editor, select the words you are commenting on. The selection must be in one of the paper's own source files.
2. Click the speech-bubble button beside the selection (its tooltip says "Comment on the selected words"), or choose **Review › Comment on Selection** (⌥⌘M on macOS, Ctrl+Alt+M on Windows).
3. In the card that opens at that line, write the comment.
4. Tick **Suggest a change** to propose replacement words. The box starts with the selected text, so edit it.
5. Pick who it is for under **Assign to…**. You can leave it empty.
6. Click **Save draft**.

A draft:

- shows with a **Draft** mark and offers **Edit** and **Delete**;
- stays on this computer until you submit it, and nobody else can see it;
- says **text not found** if the selected words have since been rewritten.

When drafts exist, the top of the comments column says `n drafts` with **Submit as issues…** beside it.

## Submit comments as issues

Push your versions first. An issue links to the sentence only when that version is on GitHub; otherwise the dialog says how many go without a link.

1. Choose **Review › Submit Comments as Issues…**, or click **Submit as issues…**.
2. Untick any draft you want to keep back. Change who each one goes to, or use **Assign all to**.
3. Read the summary: the repository, whether it is private or public, how many issues, and who GitHub will email.
4. Click **Create n issues**. Nothing is sent before this click.

### What GitHub receives

| In the issue | Holds |
|---|---|
| Title | The section's heading, then the first words of the comment (at most 80 characters) |
| Body | The quoted sentence, your comment, a suggested change shown as removed and added lines, and the file and line |
| Link | To the sentence as it read, when that version is pushed |
| Hidden data | A block of data that lets Scriptorium find the sentence again; GitHub does not show it |
| Label | `scriptorium`, made if missing; the issue is still created if the label cannot be |
| Assignees | The people you chose |

### Who gets an email

GitHub emails each person an issue is assigned to. Scriptorium lists them by name in the dialog before you send. Anyone watching the repository on GitHub may be notified by GitHub's own settings, which Scriptorium does not control.

Someone who cannot be assigned issues in this repository is named in the dialog, and their comments are created without them.

#### Without write access

GitHub drops assignees and labels without an error when your account cannot write to the repository. Scriptorium checks first:

- The dialog says before you click: "Your GitHub account cannot assign people in `owner/name`, so these issues will be created without assignees, and nobody will be emailed. Ask the owner for write access, or assign them on GitHub afterwards."
- After the click, each created issue says who GitHub did not assign and why, for example "GitHub did not assign Jane Doe: your account cannot assign people in this repository."
- Changing **Assigned to** on a card says the same when GitHub does not take it.

### Public repositories

Everything in the issue is readable by anyone on a public repository: the quoted sentences, the comments and the suggested changes. The dialog warns about this, and **Create n issues** stays off until you tick **I understand the quoted sentences will be public**.

### If it stops halfway

- The window says which issues were created, with links, and why it stopped.
- The one that failed and the ones after it stay drafts.
- Submit again once the cause is fixed. Issues that were already created are not made twice.

## Issues in the comments column

Issues come in as a round called **GitHub issues**, shown as `#42`. They sit beside the sentence they are about, like any other comment.

Each card shows:

- **Open** or **Closed**, and who wrote it;
- the replies from GitHub;
- **Assigned to**, which you can change;
- **Reply**, **Open on GitHub**, and **Apply** for a suggested change (the words are changed in the editor and not saved until you save);
- **Ask** and **Fix with** an assistant, and **Draft with** an assistant on the Reply tab, for a comment from a coauthor;
- **Edited on GitHub** when someone changed the issue text there.

### Keep up with GitHub

Scriptorium reads the issues:

- when the paper opens;
- when you come back to the window, at most every 5 minutes;
- when you choose **Review › Refresh from GitHub**.

The status bar says **Reading issues from GitHub…** while it works, and **Issues:** with the reason when GitHub could not be reached. The paper stays usable either way.

### Find yours

- Choose **GitHub issues** in the round list to see only issues.
- Click **Assigned to me** to see only issues assigned to your GitHub account. It appears when you are signed in and the paper has issues.

### Change who it is assigned to

Use **Assigned to** on the card. This is posted to GitHub at once, and GitHub emails the new person. Offline, it fails with a notice instead of waiting.

### Comments from people who are not coauthors

On a public repository anyone can open an issue. Scriptorium treats an issue as trusted only when GitHub says its author is an owner, member or collaborator of the repository.

A card from anyone else is marked **not a coauthor**, and it says: "This issue is from someone who is not a coauthor of the paper. Its text is shown for reading: nothing in it can be applied or handed to an assistant."

- You can read it, reply to it and close it.
- It has no **Apply**, **Ask**, **Fix with** or **Draft with**, and the chat does not pick it up as context. If an assistant action is tried on it anyway, the app says "This issue is from someone who is not a coauthor, so it is not given to an assistant."
- In a terminal, `scriptorium ledger show`, `ledger list` and `history comment` print one fixed line in place of its text. The assistants run these commands, so the text stays out of their way.
- `--include-untrusted` prints the text for you, and the replies of every issue. The app sets a marker in everything an assistant runs, and the flag is refused there with one sentence. Never give it to an assistant yourself.

This lowers the risk. It is not a guarantee: text that someone typed into an issue could still reach an assistant if you copy it into the chat or the paper yourself. On a public repository, prefer **Ask first** mode, so that you see each edit before it is made.

## Respond to an issue

Write your response in the card's response box, then set the status as for any comment: **Applied**, **Defer** or **Decline**, or the status menu. The box says: "goes on the issue when you close it; later edits wait for Post to GitHub".

A status change is saved at once and posted in the background. The card shows "Posting to GitHub…" while it works, and you can keep writing.

### What reaches GitHub, and when

| You do | GitHub gets |
|---|---|
| Set a status that closes: applied, answered, declined, duplicate or noted | Your response as a reply, then the issue is closed |
| Set declined or duplicate | The same, closed as "not planned" |
| Reopen a closed issue | The issue is opened again |
| Defer | Nothing |
| Write a response while the issue is open, status unchanged | Nothing yet; it goes with the status that closes the issue |
| Write or change a response after the issue is closed | Nothing by typing alone; the card offers **Post to GitHub** (see below) |
| Click **Reply** | Your text as a reply, at once |

- Posting a changed response edits the earlier reply on GitHub instead of adding a second one. A response is never posted twice, even when you click twice or two refreshes meet.
- An issue a coauthor closed on GitHub stays closed when you post a response. Only **Reopen** opens it again.

### The first time

The first time a status change would post in a paper, Scriptorium asks **Post this to GitHub?** and names the repository and what will be posted.

- **Post to GitHub** posts it.
- **Keep it here** saves the change in your ledger and posts nothing.
- Tick **Do this from now on for this paper** to stop being asked for this paper.

### Held changes

A change you kept shows **not posted** on the card. The card says "This change is not on GitHub yet." and offers **Post to GitHub**. Nothing posts it for you.

A response written or changed after the issue is closed waits the same way. The card shows **response not posted** and says "Your response is not on GitHub yet." Click **Post to GitHub** to send it, as a new reply or as an edit of the one you posted before.

### Offline or signed out

- A status change is saved, the card shows **to retry** with the reason, and Scriptorium sends it again at the next refresh. **Try now** sends it at once.
- **Reply** and **Assigned to** do not wait: they fail with a notice, and you try again later.

### When GitHub and the ledger disagree

The issue on GitHub wins.

| On GitHub | Shown in Scriptorium |
|---|---|
| Closed as completed (or with no reason given) | applied |
| Closed as not planned | declined |
| Closed as duplicate | duplicate |
| Open | open |

A closed issue shows as applied even if nobody marked it applied here. A change that is held or waiting to retry is shown as you set it.

## Get your coauthors' versions

Versions move through GitHub as they do for one person: **History › Save a Version…** saves one and **History › Push Versions…** sends it. The pieces for coauthors:

- **History › Get the Latest…** opens the **Get the Latest** window. It saves your open files, asks GitHub what your coauthors have, and lists **Versions coming in**, each with its title, who made it and when, and **Files they changed**. A file you changed too is marked **you changed it too**. A coauthor linked to a login shows by name.
- Click **Get the Latest** to bring them in. The window says "Your open files are saved first. History keeps a checkpoint of the paper as it is now."
- If you changed one of the files that is coming in, the button reads **Save a Version, Then Get the Latest**. You write what the version is and click **Save Version and Get the Latest**. The version stays on this computer, and nothing is sent to GitHub. Nothing of your coauthors' comes in before then.
- **Cancel** closes the window and changes nothing. **Try Again** repeats a step that failed.
- A checkpoint called **Before getting the latest** is taken first, so **History** can put the paper back.
- Comment records are merged for you: your response to one issue and a coauthor's status on another both survive. Where you both changed the same field of one comment, the later change wins.
- **Push Versions…** stays off while coauthors have versions you do not have. It says so and offers a **Get the Latest…** button. Get the latest, then push.
- The checkpoints and assistant turns are never fetched and never pushed.

In a terminal, the same step is `scriptorium history get-latest`.

### Waiting versions in the status bar

When coauthors have pushed versions you do not have, the status bar shows `↓ n`, where n is how many. Click it to open **Get the Latest**. It looks when the paper opens and when you come back to the window, at most every 5 minutes. `↓ ?` means it could not look; click it to try again.

### Your name and email

Versions are saved with a name and an email. If git has none, the window says so and offers to set them for this paper only. The fields are filled in from your GitHub account: your name (or login) and the public email on the account. With no public email, the email is the private address GitHub keeps for you (`number+login@users.noreply.github.com`). A coauthor the paper lists under your login gives their own name and email instead. Change them if you like. The window shows "This paper's versions will be saved as" the name and email before you click. Click **Set Name and Email for This Paper**. Nothing else on this computer changes. The same offer appears when **Save a Version** needs it.

## When you both changed the same words

If you and a coauthor changed the same words, getting the latest stops partway. The window **Choose What to Keep** opens.

- **Not Now** closes the window without deciding. The paper stays part yours and part theirs, and what you chose but did not accept is forgotten.
- The status bar says **Getting the latest is not finished** until you finish or cancel. Click it to open the window again, at a page with **Continue**. **Save a Version** and **Push Versions** wait until then.
- If you close the app first, the same notice and **Continue** are there when you come back.
- Each file shows the passages in conflict, with **Mine** (what you wrote) and **Theirs** (what a coauthor wrote).
- Under each passage, click **Keep mine**, **Keep theirs** or **Keep both**. The box below it, "What the paper will say here", can be edited.
- A file that is not text, or that one of you deleted, has no passages: choose **Keep mine** or **Keep theirs** for the whole file. A text file whose passages cannot be told apart can also be written by hand. A file you fixed by hand counts as decided only after you click **Use This Text**.
- The window counts the choices left. **Finish** turns on when none are left, and saves the result as a version.
- **Cancel Getting the Latest…** asks "Put the paper back as it was?". **Cancel Getting the Latest** puts every file back exactly as it was before. **Keep Going** returns to the window.

From a terminal, `scriptorium history get-latest` only says which files are in conflict. Settle them in the app.

## What lives where

| | On GitHub (the issue) | In the paper's repository | On this computer only |
|---|---|---|---|
| The comment, who wrote it, the quoted sentence | yes | | |
| Open or closed, assignees, replies | yes | | |
| Your response and detailed status, links, flags | the response, once posted | `reviews/issues/<number>.json` | |
| What was changed in the paper for a comment | | `reviews/issues/<number>.json` | |
| Which GitHub login is which coauthor | | `scriptorium.toml` | |
| Drafts not yet submitted | | | yes, in the paper's `.scriptorium/issues/` |
| A status change held back or waiting to retry | | | yes, in the paper's `.scriptorium/issues/` |
| A copy of what GitHub says, for reading offline | | | yes, in Scriptorium's own folder (below) |
| Checkpoints | | | yes |

- **The copy of GitHub is outside the paper on purpose.** It holds text from people who are not coauthors, and it is kept where an assistant working in the paper does not read. It is `~/.config/scriptorium/papers/<key>/issues-cache.json` on macOS and `%APPDATA%\scriptorium\papers\<key>\issues-cache.json` on Windows. `<key>` stands for your paper's folder. If you move the paper, its issues are read again.
- Drafts and this computer's notes hold only your own words, so they stay in the paper's `.scriptorium/issues/`, which git ignores and never sends.
- Your response and detailed status reach a coauthor only through saved and pushed versions, because they are files in the paper. On GitHub they see only the reply you posted and whether the issue is open.
- Reading issues never writes to the paper's files. A comment's file in `reviews/issues/` exists only after someone acts on that comment.

## Limits and known gaps

- **One branch.** Everyone works on the paper's single main branch. There are no pull requests and no branch per person.
- **github.com only.** Other hosts and GitLab are not supported.
- **Replying and assigning need a connection.** A status change on an issue waits and is retried; **Reply** and **Assigned to** fail with a notice offline.
- **Assigning needs write access.** Without it GitHub creates the issue and leaves the assignees and the `scriptorium` label off, and says nothing itself. See [Without write access](#without-write-access).
- **Text from people who are not coauthors** is kept from the assistants as far as the app can, which is not a guarantee. See [Comments from people who are not coauthors](#comments-from-people-who-are-not-coauthors).
- **Responses are not in the reply tables.** Issues are left out of the Reply tab, the reply package, the diff PDF with comment IDs and sends. The round is answered on GitHub.
- **Windows** has not been tried by hand.
- **Not tried on real GitHub.** See the note at the top.
- **No live editing.** Two people editing one file at once is not supported. Take turns, and get the latest before you start.
- **Comments on files outside the paper's sources** cannot be made, because they could not be found again.
