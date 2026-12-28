# Custom agents

An **assistant** runs the conversation. An **agent** gives it a job, instructions and limits on what it can change. A coauthor can use your Methods Reviewer with a different assistant and still start with the same questions.

**Development preview.** Use a [desktop build from `main`](development.md#build-and-run) for the agent picker and editor. The v0.4.0 installers can open the example paper and render its PDFs, but they predate custom agents.

## Try the Methods Reviewer

1. Unzip the [sample paper](demo/spectra.zip?raw=1). Choose **Open Paper…** and select the `spectra` folder.
2. Open **Assistant › Show or Hide Assistant**. [Connect an assistant](install.md#assistants-in-the-window) and choose it at the top of the pane.
3. Click the current agent’s name below the model picker and select **Methods Reviewer**. Look for the **Read-only** badge. To inspect the instructions first, open **Manage agents & rules…** and choose **Preview** beside the role.
4. Ask a question about the figure.

> Could another researcher reproduce Figure 1 from the Methods section? What would they need to ask me?

The Methods section gives the sampling interval and amplitudes. The band widths and centers appear earlier under **Peak separation**. A useful review will point to those details and ask about anything still missing, such as the limits of the wavelength grid.

To try another assistant, select it at the top of the pane. The role stays selected. Switching assistants starts a fresh conversation, so repeat the question to compare answers.

## Choose a role

| Built-in agent | Try this request | How it works |
| --- | --- | --- |
| General Assistant | “Where do we define peak separation?” | Uses your usual approval mode. |
| Scientific Drafter | “Shorten the abstract and preserve every numerical result.” | Proposes edits for you to accept or reject. |
| Manuscript Critic | “Which claims go beyond the results?” | Reports findings with file and line references in read-only mode. |
| Review Responder | “Draft a reply to comment JS1.03.” | Uses the review ledger and proposes text for your approval. Use a comment ID from your paper. |
| Coding Agent | “Check the Python figure cells for duplicate labels.” | Focuses on code blocks in `.qmd` files and analysis scripts. Uses your approval mode. |
| Section Pipeline | “Plan and draft the Results section from my outline.” | Pauses for approval after the plan and draft, then runs checks and a critique. |

Use the **paper chat** for the Section Pipeline or for work that needs the review ledger. [Parallel reviews](app-assistant.md#running-parallel-reviews) are single read-only requests. Private chats work on copies that omit the ledger.

## Create your own agent

In the assistant pane, click the sliders beside the current agent to open **Writing agents & rules**. You can start with **New agent…** or choose **Customize…** beside a built-in role.

To reproduce the [Methods Reviewer definition](examples/methods-reviewer.md) in your own paper, start with **Customize…** beside **Manuscript Critic**.

1. Set **Display name** to `Methods Reviewer`. The key becomes `methods-reviewer`. Use a different key if the paper already contains the example.
2. Set **Save in** to **This paper** to share the role with coauthors through the paper folder. Choose **Personal** to reuse it across papers on this computer.
3. Keep **Edit guardrail** at **Read-only**. Leave **Default harness** at **Any active harness** to keep the assistant you selected. Picking a specific assistant here makes it the default for this role. You can still switch manually.
4. Keep **Scientific Writing** and the paper style guide enabled. Under **Automatic context**, select **Journal profile**, **Bibliography keys** and **Figure cells & specs**. Under **Checks**, select **Citation keys** and **TODO markers**.
5. Add a short description and replace the instructions with the following text.

```text
Read the Methods section and the figure caption.
Check the parameters, units and sampling interval.
For each missing detail, quote the relevant line and ask one question.
Do not guess values or edit the manuscript.
```

<p align="center">
  <img src="images/agent-editor.webp" width="592" alt="Customize a copy with Methods Reviewer saved in this paper, read-only access, any active assistant, three context sources and two checks.">
</p>

Choose **Save agent**, then **Preview** to inspect the instructions and paper context. Close the preview, click **Use** beside your new role and choose **Done**.

### Control edits and checks

- **Read-only** is for critique and questions. The agent reports its findings in chat.
- **Propose only** asks you to accept or reject edits even when you usually accept edits automatically.
- **Follow approval mode** uses the [approval settings](app-assistant.md#approval-modes) for the selected assistant.

After an agent changes a `.qmd` or `.py` file in the paper chat, Scriptorium runs the selected checks on changed files. A read-only review leaves files untouched. To run its checks separately, use the [command line](command.md#agents-and-checks). A matching citation key confirms that an entry exists in the bibliography. You still need to check whether the source supports the claim.

### Share instructions with coauthors

Paper agents are Markdown files in `agents/` by default. Share the file with the paper, along with any custom rulesets from `rules/`. For a key such as `methods-reviewer`, Scriptorium looks in the paper first, then your personal collection, then the built-in roles.

To reuse a lab convention across roles, open **Manage agents & rules… › Writing rulesets › New ruleset…**. Save it, then select it under **Writing rulesets** in each agent’s editor. If you already have a style guide, set `style_guide = "style.md"` at the top level of `scriptorium.toml` and enable **Include paper style_guide**.

## Use the instructions outside Scriptorium

Open **Manage agents & rules… › Preview** for the role. Choose **Cloud** or **Local (compact)**, review the text for manuscript details you want to keep private, then click **Copy**. Paste it into another assistant with the passage you want reviewed.

<p align="center">
  <img src="images/agent-preview.webp" width="592" alt="The Methods Reviewer preview shows its instructions and scientific writing rules, with Cloud, Local (compact) and Copy controls.">
</p>

With the [command line](command.md#agents-and-checks) installed from `main`, run this in the sample folder to print the same compact instructions.

```sh
scriptorium agent prompt methods-reviewer --compact
```

The copied text carries the instructions and selected context. The external assistant controls its own file permissions. Scriptorium’s approval prompts, automatic checks and undo history apply inside Scriptorium.
