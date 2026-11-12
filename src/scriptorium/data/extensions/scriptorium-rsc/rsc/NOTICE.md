# The `rsc` BibTeX style, as its author distributes it

This folder is not Scriptorium's work. It holds the `rsc` package by Joseph Wright,
"BibTeX style for use with RSC journals", version 3.1f of 2016-08-22, complete and
unmodified:

- `LICENSE.md`, `README.md`, `rsc.dtx` and `rsc.pdf` are the package as CTAN has it
  (https://ctan.org/pkg/rsc, https://mirrors.ctan.org/macros/latex/contrib/rsc.zip).
- `rsc.bst`, `angew.bst` and `rsc.sty` are the files generated from `rsc.dtx`, as
  TeX Live distributes them (its `rsc` package).

It is released under the LaTeX Project Public License, version 1.3c or later
(https://www.latex-project.org/lppl/lppl-1-3c.txt), which allows a complete,
unmodified copy of a work to be distributed, and the files generated from it.
Nothing here has been changed. Its maintainer is Joseph Wright, who gives no
support for Scriptorium.

Scriptorium uses one file of it, `rsc.bst`: the RSC-style format names it as the
bibliography style, so that a LaTeX without the `rsc` package (TinyTeX has none
unless it is added) still sets references the way RSC journals do. A submission
bundle carries a copy of `rsc.bst` beside the manuscript for the same reason.
