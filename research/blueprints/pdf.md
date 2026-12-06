# PDF reading and writing

The review ledger stores PDF object numbers and rectangles measured in points from the upper-left of the visible, unrotated page. A PDF's native origin is at the bottom left and its crop box can have a nonzero origin.

| Library | Inputs | Outputs and constraints |
| --- | --- | --- |
| pypdf | Page tree, annotation dictionaries, outlines and info dictionary | Resolve indirect annotations on the input before cloning. Object numbers can change across a rewrite. Thread replies against the cloned parent's indirect reference. Import outlines when appending a document. |
| pypdfium2 | PDF bytes, page number and text page | Character boxes, Unicode, fill colours and font sizes. Generated spaces and line separators can have empty boxes. A discretionary line-end hyphen can appear as U+FFFE. Keep word coordinates on their physical lines. |
| PDFium render | Page, scale, crop, annotation flag | A bitmap owned by PDFium. Copy the pixels before closing it. PDFium calls from different server requests must be serialized, including closing handles. |

The installer uses the default PDFium build for each platform. The wheel includes PDFium's third-party notices under its distribution metadata. The existing Pillow dependency writes PNGs. The pypdf distribution carries the Adobe Core 14 metrics needed to wrap Helvetica legends and place adjacent labels.

## Redistribution audit

The CPython 3.13 macOS arm64 installer contains 51 distributions with the Google extra. The Windows x64 binary-wheel resolution has the same names and versions, including the platform-independent Scriptorium wheel. This inventory uses the staged wheel metadata, with licence classifiers where the licence field is absent.

The migration adds two distributions. pypdf 7.2.0 ships a universal Python wheel and needs no additional distributions on Python 3.13. pypdfium2 5.15.2 ships PDFium binaries for both installer targets and declares no required Python dependencies. ReportLab 5.1.3's wheel includes DarkGarden under the GPL with a font exception. The installer uses pypdf's Helvetica metrics and page composition instead. [pypdf](https://pypi.org/project/pypdf/7.2.0/) · [pypdfium2](https://pypi.org/project/pypdfium2/5.15.2/)

PDFium uses BSD-3-Clause. Its wheel retains the third-party terms for FreeType (FTL), HarfBuzz, ICU, AGG, Abseil, Highway, JPEG, OpenJPEG, PNG, TIFF, Little CMS, zlib, Brotli, libyuv, fast_float, dragonbox, simdutf and the LLVM components. The installer reproduces the wheel's complete licence directory. The notices also cover other build configurations. In particular, the GNU runtime notice under `cibw_musl` covers the musl build, and the GPL references in ICU's notice describe upstream configure scripts. Neither script nor musl runtime is in the two selected PDF wheels. [PDFium component licences](https://github.com/pypdfium2-team/pypdfium2/tree/stable/BUILD_LICENSES)

Pillow's wheel reproduces both FreeType licence options. Scriptorium uses the FreeType Project under the FreeType License. Pillow's XZ notice also covers command-line tools and scripts. Its liblzma library uses 0BSD.

**Copier and the paper templates.** The installer builds `jinja2-ansible-filters 1.3.2+scriptorium` from the MIT-licensed source in this repository. Each shipped template from v0.1.0 through v0.4.0 uses five extension filters. JSON and YAML format the front matter and saved answers. Regular expression replacement and search format journal settings, derive slugs and validate answers. The date filter writes the creation date in STATUS.md. Twelve new paper trees (three answer sets at each tag) and three v0.2.0 → v0.4.0 updates matched upstream 1.3.2 byte for byte, including the saved answers. [Filter source](../../packaging/jinja2-ansible-filters/jinja2_ansible_filters.py)

**Audit result.** Neither target contains a Python distribution licensed under GPL, LGPL or AGPL. The installed-resource check verifies the replacement module and its MIT licence against the checkout and rejects the upstream package directory or duplicate distribution metadata. Certifi and pathspec retain their MPL-2.0 source and notices. NumPy's Windows wheel identifies GCC runtime code in its OpenBLAS DLL under GPL-3.0-or-later WITH GCC-exception-3.1. The Apple silicon NumPy wheel includes that upstream notice and has no matching bundled GCC runtime dylib. Separate toolchain programs, including Git and TeX components, retain their existing notices.

| Distribution | Version | Declared licence |
| --- | --- | --- |
| annotated-types | 0.8.0 | MIT |
| certifi | 2026.10.23 | MPL-2.0 |
| cffi | 2.1.1 | MIT-0 |
| charset-normalizer | 3.5.2 | MIT |
| colorama | 0.4.6 | BSD License |
| copier | 9.19.1 | MIT |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause |
| dunamai | 1.26.3 | MIT |
| funcy | 2.1 | BSD |
| google-api-core | 2.44.0 | Apache 2.0 |
| google-api-python-client | 2.201.0 | Apache 2.0 |
| google-auth | 2.62.1 | Apache 2.0 |
| google-auth-httplib2 | 0.4.4 | Apache 2.0 |
| google-auth-oauthlib | 1.5.0 | Apache 2.0 |
| googleapis-common-protos | 1.76.0 | Apache-2.0 |
| httplib2 | 0.32.1 | MIT |
| idna | 3.20 | BSD-3-Clause |
| Jinja2 | 3.1.6 | BSD License |
| jinja2-ansible-filters | 1.3.2+scriptorium | MIT |
| MarkupSafe | 3.0.4 | BSD-3-Clause |
| numpy | 2.5.4 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| oauthlib | 4.0.1 | BSD-3-Clause |
| opentelemetry-api | 1.45.2 | Apache-2.0 |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause |
| pathspec | 1.1.1 | Mozilla Public License 2.0 (MPL 2.0) |
| pillow | 13.0.0 | MIT-CMU |
| platformdirs | 4.14.3 | MIT |
| plumbum | 2.0.2 | MIT |
| prompt_toolkit | 3.0.53 | BSD License |
| proto-plus | 1.29.0 | Apache 2.0 |
| protobuf | 7.36.2 | 3-Clause BSD License |
| pyasn1 | 0.6.5 | BSD-2-Clause |
| pyasn1_modules | 0.4.2 | BSD |
| pycparser | 3.12 | BSD-3-Clause |
| pydantic | 2.14.2 | MIT |
| pydantic_core | 2.50.2 | MIT |
| Pygments | 2.21.0 | BSD-2-Clause |
| pyparsing | 3.3.3 | MIT |
| pypdf | 7.2.0 | BSD-3-Clause |
| pypdfium2 | 5.15.2 | BSD-3-Clause, Apache-2.0, dependency licenses |
| PyYAML | 6.0.3 | MIT |
| questionary | 2.1.1 | MIT |
| RapidFuzz | 3.14.6 | MIT |
| requests | 2.34.2 | Apache-2.0 |
| requests-oauthlib | 2.0.0 | ISC |
| scriptorium | 0.4.0 | MIT |
| typing-inspection | 0.4.4 | MIT |
| typing_extensions | 4.16.0 | PSF-2.0 |
| uritemplate | 4.2.0 | BSD 3-Clause OR Apache-2.0 |
| urllib3 | 2.8.0 | MIT |
| wcwidth | 0.9.4 | MIT License |
