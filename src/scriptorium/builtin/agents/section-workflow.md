---
name: Section Pipeline
description: Guided 3-stage workflow — plan paragraph structure, draft prose, then run deterministic checks and a read-only critique.
rules:
  - scientific-writing
use_paper_style_guide: true
access: propose-only
context:
  - journal
  - outline
  - bib_keys
checks:
  - citations
  - one_sentence_per_line
  - ai_tells
recommended_effort: high
workflow:
  - id: plan
    title: Plan paragraph structure
    agent: critic
    prompt: "Review the paper outline and surrounding text for the target section. Propose a concise paragraph-by-paragraph plan with clear topic sentences and note any missing data or citations. Do not edit files."
    gate: approve
  - id: draft
    title: Draft prose
    agent: drafter
    prompt: "Draft or revise the target section following the approved paragraph plan and all active scientific writing rules. Keep one sentence per line and use explicit TODO(ref: ...) or TODO(num: ...) markers rather than guessing."
    gate: approve
  - id: verify
    title: Check & Critique
    agent: critic
    checks:
      - citations
      - one_sentence_per_line
      - ai_tells
    prompt: "Audit the drafted prose against the scientific writing rules and the deterministic check findings below. Report only concrete issues worth fixing, with file paths and line numbers."
---

Run this structured 3-stage writing workflow when drafting or substantially rewriting a manuscript section.
