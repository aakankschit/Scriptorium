---
name: Scientific Writing
description: Clear, evidence-grounded scientific prose for Quarto manuscripts.
banned_phrases:
  - delve
  - tapestry
  - testament to
  - realm of
  - game[- ]changer
  - underscores? the importance
  - it is worth noting
  - it is important to note
  - in recent years, there has been
  - plays? a (?:crucial|pivotal|vital) role
  - sheds? light on
  - paves? the way
  - not only .{1,80} but also
  - in summary, this study
---

## Paragraph & Sentence Structure
- Open each paragraph with a clear topic sentence stating its main takeaway.
- Keep one core idea per paragraph; connect sentences logically without throat-clearing transitions.
- Write **one sentence per line** in `.qmd` files so diffs stay clean and readable.
- Prefer short, direct sentences over nested clauses.

## Evidence & Claim Discipline
- Never invent numbers, statistics, experimental outcomes, or citations.
- Use only citation keys present in the paper's `.bib` file(s). If a citation or value is missing, insert an explicit `TODO(ref: ...)` or `TODO(num: ...)` marker instead of guessing.
- Match claim strength to the evidence shown; distinguish observation, correlation, and mechanism.

## Clarity, Tense & Voice
- Prefer concrete quantitative statements over vague intensifiers (e.g., "decreased error by 18%" rather than "dramatically improved performance").
- Use past tense for what was done and observed in this study; present tense for established facts and references to figures, tables, or sections (e.g., "`@fig-results` shows...").
- Prefer active voice where agency clarifies the statement; keep passive voice when the object or method is the focus.

## Avoiding AI Tells
- Avoid formulaic openings ("In recent years...", "It is important to note that..."), rhetorical contrasts ("not merely X, but Y"), inflated significance claims, and unnecessary em-dash flourishes.
- Do not pad prose with synonym triplets or repetitive wrap-up sentences at the end of every paragraph.

## Quarto & Manuscript Mechanics
- Preserve existing citation keys (`[@key]`), cross-references (`@fig-*`, `@tbl-*`, `@sec-*`), math, YAML frontmatter, and `{python}` figure cells.
- Change only what the task requires and preserve the author's terminology and voice.
