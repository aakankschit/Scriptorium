"""A stand-in for a publisher's LaTeX article template, for the tests of what
Scriptorium does with an author's own copy of one (formats.keep_template, and the
artwork the RSC-style layout takes from it).

RSC's own template is RSC's, so it does not sit in this repository. What is written
here is laid out the way the code expects of it: a main .tex with the line
`%%%TITLE, AUTHORS AND ABSTRACT%%%`, and artwork in a `head_foot` folder under the
names the code looks for. Every word and every picture in it is made up.

Also here, for the tests of journals an author adds: a small Quarto format extension
of a made-up journal (quarto_extension), so that none is ever downloaded, and
stand-ins for the files the achemso class keeps for its journals (achemso), so that
no test depends on the LaTeX a computer has.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

MAIN = r"""%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%
%A stand-in for a publisher's article template, written for Scriptorium's tests
%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%%

\documentclass[twoside,twocolumn,10pt]{article}
\usepackage[super,sort&compress,comma]{natbib}
\usepackage[left=1.5cm, right=1.5cm, top=1.8cm, bottom=2.0cm]{geometry}
\usepackage{graphicx}
\usepackage[format=plain,font={small,sf},labelfont=bf,labelsep=space]{caption}
\usepackage{fancyhdr}
\usepackage{array}
\usepackage[T1]{fontenc}
\usepackage[usenames,dvipsnames]{xcolor}
\usepackage{hyperref}
%%%Please leave the packages as they are.%%%

\providecommand{\balance}{}% the real one comes from a package not every LaTeX has
\definecolor{cream}{RGB}{222,217,201}

%%%%%%%%% Preamble of the bibliography, can be commented or deleted
\def\bibpreamble{A note that the template prints above the references, costing \$5 {to keep}.}
%%%%%%%%%

\begin{document}

\pagestyle{fancy}
\thispagestyle{plain}

%%%PAGE SETUP - Please do not change any commands within this section%%%
\renewcommand{\thefootnote}{\fnsymbol{footnote}}
\setcounter{secnumdepth}{5}
\renewcommand{\figurename}{\small{Fig.}~}
%%%END OF PAGE SETUP%%%

%%%FOOTER%%%
\fancyfoot{}
\fancyfoot[LO,RE]{\includegraphics[height=9pt]{head_foot/LF}}
\fancyfoot[RO,LE]{\footnotesize{\sffamily{$\cdot$~\thepage}}}
\fancyhead{}
\renewcommand{\headrulewidth}{0pt}
\setlength{\columnsep}{6.5mm}
%%%END OF FOOTER%%%

%%%TITLE, AUTHORS AND ABSTRACT%%%
\twocolumn[
  \begin{@twocolumnfalse}
{\includegraphics[height=20pt]{head_foot/journal_name}\par}
\vspace{1em}
\sffamily
\begin{tabular}{m{3.5cm} p{13.5cm} }

\includegraphics{head_foot/DOI} & \noindent\LARGE{\textbf{A stand-in title$^\dag$}} \\%The title goes here instead of the text "A stand-in title"
\vspace{0.3cm} & \vspace{0.3cm} \\

 & \noindent\large{First Name,$^{\ast}$\textit{$^{a}$} and Second Name\textit{$^{b}$}} \\%The names go here instead of "First Name", etc.

\includegraphics{head_foot/dates} & \noindent\normalsize{A stand-in abstract of one paragraph, with a price of \$5.} \\%The abstract goes here

\end{tabular}

 \end{@twocolumnfalse} \vspace{0.6cm}

  ]
%%%END OF TITLE, AUTHORS AND ABSTRACT%%%

%%%FONT SETUP - please do not change any commands within this section
\rmfamily
\section*{}
\vspace{-1cm}

%%%FOOTNOTES%%%

\footnotetext{\textit{$^{a}$~A stand-in address. E-mail: someone@example.org}}
\footnotetext{\textit{$^{b}$~Another stand-in address.}}

%%%END OF FOOTNOTES%%%

%%%MAIN TEXT%%%%
The stand-in text of the article\cite{standin2000} appears here.

\section{A stand-in section}
With a figure that is not there: \includegraphics[height=3cm]{example1}

%%%END OF MAIN TEXT%%%

%The \balance command evens out the columns of the last page.

\balance

%%%REFERENCES%%%
\bibliography{standin} %the name of your .bib file
\bibliographystyle{unsrtnat} %a style every LaTeX has
\end{document}
"""

# Grey rectangles under the names the template gives its pictures: the four the layout
# uses (formats.RSC_ARTWORK), and two it leaves alone.
ARTWORK = {"LF": (240, 18), "journal_name": (320, 40), "RSC_LOGO_CMYK": (120, 80), "header_bar": (1200, 12),
           "DOI": (180, 40), "dates": (180, 80)}


def rsc_template(folder: Path, *, artwork: bool = True) -> Path:
    """Write the stand-in template into `folder` and return it."""
    from PIL import Image

    folder.mkdir(parents=True, exist_ok=True)
    (folder / "article-template.tex").write_text(MAIN)
    (folder / "standin.bib").write_text("@article{standin2000,\n  author = {Standin, A.},\n  year = {2000}\n}\n")
    if artwork:
        (folder / "head_foot").mkdir(exist_ok=True)
        for name, size in ARTWORK.items():
            Image.new("RGB", size, (230, 230, 230)).save(folder / "head_foot" / f"{name}.png", dpi=(300, 300))
    return folder


CLASS = r"""\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{%s}[2026/01/01 A made-up journal's class, for Scriptorium's tests]
\DeclareOption*{\PassOptionsToClass{\CurrentOption}{article}}
\ProcessOptions\relax
\LoadClass{article}
\pagestyle{myheadings}
\AtBeginDocument{\markright{Journal of Made-up Results}}
"""


def quarto_extension(folder: Path, name: str = "jmadeup", org: str | None = "madeup", *, engine: str | None = "pdflatex",
                     formats: tuple[str, ...] = ("pdf", "html"), title: str = "Journal of Made-up Results") -> Path:
    """Write a small Quarto format extension into `folder`/_extensions/ and return
    `folder`: a made-up journal's, with a class of its own beside it (a format
    resource), references by natbib, and nothing that needs more than a plain
    LaTeX. No real journal's extension is in the tests: none is downloaded."""
    ext = folder / "_extensions" / org / name if org else folder / "_extensions" / name
    ext.mkdir(parents=True, exist_ok=True)
    lines = [f"title: {title}", "author: Nobody", "version: 0.1.0", 'quarto-required: ">=1.4.0"', "contributes:",
             "  formats:", "    common:", "      number-sections: true"]
    if "pdf" in formats:
        lines += ["    pdf:", f"      documentclass: {name}",
                  *([f"      pdf-engine: {engine}"] if engine else []),
                  "      cite-method: natbib", "      biblio-style: plainnat", "      format-resources:",
                  f"        - {name}.cls"]
        (ext / f"{name}.cls").write_text(CLASS % name)
    lines += [line for base in formats if base != "pdf" for line in (f"    {base}:", "      toc: true")]
    (ext / "_extension.yml").write_text("\n".join(lines) + "\n")
    return folder


# The files the achemso class keeps for its journals, as far as Scriptorium reads them:
# made up here so that no test depends on which achemso a computer has, or on having one.
ACHEMSO = {
    "jctcce": ("J. Chem. Theory Comput.", "\\def\\acs@type@list{article,suppinfo}\n"),
    "jcisd8": ("J. Chem. Inf. Model.", "\\def\\acs@type@list{article,suppinfo}\n\\SectionNumbersOff\n"),
    "ancac3": ("ACS Nano", "\\def\\acs@type@list{%\n  article,%\n  perspective,%\n  suppinfo%\n}\n"
                           "\\SectionNumbersOff\n\\setkeys{acs}{keywords = true}\n"),
    # (what follows the test of the manuscript type is for communications alone)
    "jacsat": ("J. Am. Chem. Soc.", "\\SectionNumbersOff\n\\ifx\\acs@manuscript\\acs@manuscript@communication\\else\n"
                                    "  \\expandafter\\endinput\n\\fi\n\\SectionsOff\n"),
    "aelccp": ("ACS Energy Lett.", "\\def\\acs@type@list{letter,perspective}\n\\SectionsOff\n"),
    "orlef7": ("Org. Lett.", "\\def\\acs@type@default{communication}\n\\def\\acs@type@list{communication}\n"
                             "\\SectionNumbersOff\n"),
}


def achemso(folder: Path, version: str = "3.14") -> Path:
    """Write stand-ins for achemso's journal files into `folder` and return it."""
    folder.mkdir(parents=True, exist_ok=True)
    for code, (name, body) in ACHEMSO.items():
        (folder / f"achemso-{code}.cfg").write_text(
            f"%%\n%% This is file `achemso-{code}.cfg', a stand-in.\n%%\n\\ProvidesFile{{achemso-{code}.cfg}}\n"
            f"  [2026-01-01 v{version} achemso configuration: {name}]\n{body}")
    (folder / "achemso-notes.cfg").write_text("% not a journal's file: it provides nothing\n")
    return folder


def zipped(folder: Path, archive: Path, inside: str = "Stand-in template") -> Path:
    """The folder as a download would hold it: a .zip with one folder in it."""
    with zipfile.ZipFile(archive, "w") as z:
        for f in sorted(folder.rglob("*")):
            if f.is_file():
                z.write(f, f"{inside}/{f.relative_to(folder).as_posix()}")
    return archive


def springer_template(folder: Path, style: bytes = b"% stand-in") -> Path:
    """An invented class with the title-block interface, packaged like the download."""
    (folder / "bst").mkdir(parents=True)
    (folder / "bst" / "sn-basic.bst").write_bytes(style)
    (folder / "sn-jnl.cls").write_text(r"""\ProvidesClass{sn-jnl}[2026/01/01 Test fixture]
\DeclareOption{iicol}{\PassOptionsToClass{twocolumn}{article}}
\DeclareOption*{}
\ProcessOptions\relax
\LoadClass{article}
\RequirePackage[numbers]{natbib}
\bibliographystyle{sn-basic}
\newcommand\people{}
\newcommand\details{}
\RenewDocumentCommand\author{s O{} m}{\g@addto@macro\people{#3\textsuperscript{#2\IfBooleanT{#1}{*}} }}
\RenewDocumentCommand\title{O{} m}{\gdef\@title{#2}}
\newcommand\fnm[1]{#1}
\newcommand\sur[1]{#1}
\newcommand\affil[2][]{\g@addto@macro\details{\par #1 #2}}
\newcommand\orgdiv[1]{#1}
\newcommand\orgname[1]{#1}
\newcommand\email[1]{\g@addto@macro\details{\par #1}}
\newcommand\equalcont[1]{\g@addto@macro\details{\par #1}}
% sn-jnl leaves bold math active after setting the authors in the title block.
\renewcommand\abstract[1]{\g@addto@macro\details{\par{\boldmath #1\par}}}
\newcommand\keywords[1]{\g@addto@macro\details{\par #1}}
\renewcommand\maketitle{\section*{\@title}\people\details\par}
""")
    return folder
