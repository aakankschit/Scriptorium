"""The pure functions behind taking references from Zotero (contract section 1, R1-R23):
keys in Pandoc's syntax, comparing two entries, reading a .bib, appending to it and
refreshing it in place, and editing one table of the settings file.

Written blind, from the contract alone. `formats.bib_pieces` is the reference reader of a
.bib: expected texts are built from its pieces (by offset), not restated by hand. Tests
whose expectation the contract does not pin are named `test_unpinned_...` and kept at the
end of their section."""

from __future__ import annotations

import copy
import tomllib

import pytest
from rapidfuzz import fuzz

from scriptorium import config
from scriptorium import refs
from scriptorium.formats import bib_pieces


# ---------------------------------------------------------------------------
# Helpers: where each piece of a .bib stands, by the reference reader
# ---------------------------------------------------------------------------

def spans(text: str) -> list[tuple[dict, int, int]]:
    """Each piece of `bib_pieces(text)` with its start and end offset in `text`."""
    out, pos = [], 0
    for p in bib_pieces(text):
        start = text.find(p["text"], pos)
        assert start >= 0, "bib_pieces gave a piece that is not in the text"
        out.append((p, start, start + len(p["text"])))
        pos = start + len(p["text"])
    return out


def entry_span(text: str, key: str) -> tuple[int, int]:
    """Offsets of the one entry (kind 'entry') whose key is exactly `key`."""
    found = [(s, e) for p, s, e in spans(text) if p["kind"] == "entry" and p["key"] == key]
    assert len(found) == 1, f"fixture should have exactly one entry {key!r}, has {len(found)}"
    return found[0]


def entry_text(text: str, key: str) -> str:
    s, e = entry_span(text, key)
    return text[s:e]


def splice(text: str, replacements: dict[str, str]) -> str:
    """`text` with the entries named replaced, by offset (never by searching for their bytes)."""
    cuts = sorted((entry_span(text, k), v) for k, v in replacements.items())
    out, pos = [], 0
    for (s, e), v in cuts:
        out.append(text[pos:s])
        out.append(v)
        pos = e
    out.append(text[pos:])
    return "".join(out)


def appended(text: str, new: list[str]) -> str:
    """R10: the text, its trailing whitespace replaced, then each entry stripped after one
    empty line; ending in one newline. Nothing before the first entry when the text is blank."""
    body = "\n\n".join(n.strip() for n in new)
    if not text.strip():
        return body + "\n"
    return text.rstrip() + "\n\n" + body + "\n"


def keys_of(text: str) -> list[str]:
    return [p["key"] for p in bib_pieces(text) if p["kind"] == "entry"]


def assert_raises_naming(fn, *args, names: str | None = None):
    with pytest.raises(SystemExit) as e:
        fn(*args)
    if names is not None:
        assert names in str(e.value), f"the error should name {names!r}: {e.value}"
    return e.value


# ---------------------------------------------------------------------------
# Fixtures (all made up)
# ---------------------------------------------------------------------------

# A file such as a person keeps: comments, @string, @preamble, @comment, loose text with an
# `@` that opens nothing, tabs, a `( )` entry, non-ASCII, a corporate author, and several
# empty lines at the end.
MIXED = (
    "% My bibliography.   Cite as [@key], or mail someone@example.org.\n"
    "@comment{jabref-meta: databaseType:bibtex;}\n"
    "\n"
    "@string{jcim = \"J. Chem. Inf. Model.\"}\n"
    "@preamble{\"\\newcommand{\\noop}[1]{}\"}\n"
    "\n"
    "loose text between entries, résumé, naïve\n"
    "@article{Smith2020,\n"
    "\tauthor = {Smith, Jane and Jones, Bo},\n"
    "\ttitle = {Stacking {{Gaussian}} Processes},\n"
    "\tjournal = jcim,\n"
    "\tyear = {2020},\n"
    "\tdoi = {10.1000/ABC\\_1}\n"
    "}\n"
    "   \n"
    "some more loose text\n"
    "\n"
    "@Book(doe2019,\n"
    "  author = \"John Doe\",\n"
    "  title = \"Wörterbuch der Chemie\",\n"
    "  publisher = \"Verlag\",\n"
    "  year = 2019\n"
    ")\n"
    "@misc{who2021, author = {{World Health Organization}}, title = {Global report on things}, year = {2021}}\n"
    "\n"
    "\n"
    "\n"
)

SMITH_FRESH = """\
@article{Smith2020,
  author = {Smith, Jane and Jones, Bo},
  title = {Stacking {{Gaussian}} Processes},
  journal = {J. Chem. Inf. Model.},
  volume = {61},
  year = 2021,
  doi = {10.1000/abc_1}
}"""

NEW_A = r"""
   @article{brandnew2022,
  author = {Ng, Ana and Ortiz, Luis and Pérez, Eva},
  title = {Solvation of {\"o}dd things: \emph{A} study \& more \1},
  journal = {Made-up Letters},
  year = {2022},
  doi = {10.9999/new.2022.1}
}

"""

NEW_B = """@inproceedings{second2023, title = {A second paper}, booktitle = {Proc. Things}, year = {2023}}"""


def test_fixtures_read_as_the_reference_reader_reads_them():
    # Guards the oracles below: if this fails the fixtures, not the code under test, are wrong.
    assert keys_of(MIXED) == ["Smith2020", "doe2019", "who2021"]
    assert all(p["closed"] for p in bib_pieces(MIXED))
    assert [p["kind"] for p in bib_pieces(MIXED)][:4] == ["text", "comment", "string", "preamble"]
    assert keys_of(NEW_A) == ["brandnew2022"] and keys_of(NEW_B) == ["second2023"]


# ---------------------------------------------------------------------------
# R1, R2: keys in the text
# ---------------------------------------------------------------------------

PUNCT = list(":.#$%&-+?<>~/")


@pytest.mark.parametrize("key", [
    "smith2020", "smith:2020:J.Chem", "a-b_c", "a", "_", "9", "_x", "2020smith", "__init__",
    "Smith2020a", "a:b:c:d", "x/y/z", "a1-b2-c3", "ABC_DEF",
] + [f"a{p}b" for p in PUNCT] + [f"a{p}b{p}c" for p in PUNCT])
def test_fits_bare_is_true_for_keys_pandoc_reads_without_braces(key):
    assert refs.fits_bare(key) is True


@pytest.mark.parametrize("key", [
    "smith:2021:J.Chem.", "o'brien2020", "a..b", "-a", "", "a b",
    "a:", "a.", "a-", "a/", "a~", ".a", ":a", "#a", "/a",
    "a.:b", "a--b", "a-.b", "a:-b",
    "a,b", "a;b", "a!b", "a=b", "a(b)", 'a"b', "a*b", "a@b", "a'b", "a|b", "a\\b", "a^b",
    "a\tb", " a", "a ", "smith2020\n", "\nsmith2020", "a\u00a0b",
    "a{b", "a}b",
])
def test_fits_bare_is_false_for_keys_pandoc_needs_braces_for(key):
    assert refs.fits_bare(key) is False


def test_fits_bare_follows_the_contracts_ascii_character_class():
    # R1 pins `[A-Za-z0-9_]`: a letter or digit outside ASCII does not fit, though `\w`
    # (Python's default) would take it. Citing such a key with braces is always safe.
    for key in ["müller2020", "smith2020é", "ångström", "a\u0663b", "\u0663"]:
        assert refs.fits_bare(key) is False, key
        assert refs.cite(key) == "@{" + key + "}"


@pytest.mark.parametrize("key", ["smith2020", "smith:2020:J.Chem", "a-b_c", "_x", "9z"])
def test_cite_writes_a_bare_key_bare(key):
    assert refs.cite(key) == "@" + key


@pytest.mark.parametrize("key", ["smith:2021:J.Chem.", "o'brien2020", "a..b", "-a", "a b", "x."])
def test_cite_puts_braces_round_a_key_that_does_not_fit(key):
    assert refs.cite(key) == "@{" + key + "}"


@pytest.mark.parametrize("key", ["a{b", "a}b", "{a}", "smith{2020}", "}", "{"])
def test_cite_refuses_a_key_with_a_brace(key):
    with pytest.raises(SystemExit):
        refs.cite(key)


def test_cite_and_fits_bare_agree_on_every_case():
    for key in ["smith2020", "smith:2021:J.Chem.", "a..b", "a.b", "x-", "_"]:
        assert refs.cite(key) == ("@" + key if refs.fits_bare(key) else "@{" + key + "}")


# ---------------------------------------------------------------------------
# R3: doi_of
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("field", [
    "doi = {10.1000/ABC_1}",
    "doi = {10.1000/abc\\_1}",
    'doi = "10.1000/Abc_1"',
    "DOI = {https://doi.org/10.1000/ABC_1}",
    "Doi = {http://doi.org/10.1000/abc_1}",
    "doi = {https://dx.doi.org/10.1000/abc_1}",
    "doi = {http://dx.doi.org/10.1000/abc_1}",
    "doi = {HTTPS://DOI.ORG/10.1000/ABC\\_1}",
    "doi = {Https://Dx.Doi.Org/10.1000/abc_1}",
    "doi = {doi:10.1000/abc_1}",
    "doi = {DOI:10.1000/ABC_1}",
    "doi = {  10.1000/abc_1  }",
    "doi = { https://doi.org/10.1000/abc\\_1 }",
    "doi={10.1000/abc_1}",
    "doi   =   {10.1000/abc_1}",
])
def test_doi_of_normalises_every_spelling_to_one(field):
    entry = "@article{k,\n  title = {T},\n  " + field + ",\n  year = {2020}\n}"
    assert refs.doi_of(entry) == "10.1000/abc_1"


def test_doi_of_reads_the_doi_field_when_it_is_the_last_field_without_a_comma():
    assert refs.doi_of("@article{k, title = {T}, doi = {10.1/X}}") == "10.1/x"
    assert refs.doi_of("@article{k, title = {T},\n\tdoi = {10.1/X}\n}") == "10.1/x"
    assert refs.doi_of("@article(k, title = {T}, doi = {10.1/X})") == "10.1/x"


@pytest.mark.parametrize("entry", [
    "@article{k, title = {T}, year = {2020}}",
    "@article{k, title = {T}, doi = {}}",
    "@article{k, title = {T}, doi = {   }}",
    '@article{k, title = {T}, doi = ""}',
])
def test_doi_of_is_none_without_a_doi(entry):
    assert refs.doi_of(entry) is None


def test_doi_of_reads_only_the_doi_field_not_its_lookalikes():
    # `shortdoi`, a doi URL in `url`, and `doi = ...` inside another field's value are not the doi field.
    e = ("@article{k,\n  shortdoi = {10/abcd},\n  url = {https://doi.org/10.5555/wrong},\n"
         "  note = {see doi = {10.6666/alsowrong}},\n  doi = {10.1000/right},\n  title = {T}\n}")
    assert refs.doi_of(e) == "10.1000/right"
    no_field = "@article{k,\n  shortdoi = {10/abcd},\n  note = {doi = {10.6666/notafield}},\n  title = {T}\n}"
    assert refs.doi_of(no_field) is None


# ---------------------------------------------------------------------------
# R4: title_of
# ---------------------------------------------------------------------------

def test_title_of_the_pinned_example_normalises_equal():
    a = refs.title_of("@article{a, title = {{Stacking {{Gaussian}} Processes}}}")
    b = refs.title_of("@article{b, title = {Stacking Gaussian processes}}")
    assert a == b and a is not None


def test_title_of_lowercases_and_makes_each_run_of_non_alphanumerics_one_space():
    assert refs.title_of("@article{k, title = {Stacking Gaussian Processes}}") == "stacking gaussian processes"
    assert refs.title_of("@article{k, title = {  Graph-based   models: a {R}eview!  }}") == "graph based models a review"
    assert refs.title_of('@article{k, title = "Quoted, Title -- 2nd ed."}') == "quoted title 2nd ed"
    assert refs.title_of("@article{k, title = {A\n\t  multi-line\n  title}}") == "a multi line title"


def test_title_of_reads_the_title_field_not_booktitle_or_shorttitle():
    e = ("@inproceedings{k,\n  booktitle = {Proceedings of Other Things},\n"
         "  shorttitle = {Short},\n  title = {The Real Title},\n  year = {2020}\n}")
    assert refs.title_of(e) == "the real title"
    assert refs.title_of("@inproceedings{k, booktitle = {Proceedings of Things}}") is None


@pytest.mark.parametrize("entry", [
    "@article{k, year = {2020}}",
    "@article{k, title = {}}",
    "@article{k, title = {{}}}",
    "@article{k, title = {  -- : !  }}",
])
def test_title_of_is_none_when_nothing_is_left(entry):
    assert refs.title_of(entry) is None


# ---------------------------------------------------------------------------
# R5: same_work
# ---------------------------------------------------------------------------

def art(key="k", title=None, doi=None, year="2020"):
    fields = [f"title = {{{title}}}" if title is not None else None,
              f"doi = {{{doi}}}" if doi is not None else None,
              f"year = {{{year}}}"]
    return "@article{" + key + ",\n  " + ",\n  ".join(f for f in fields if f) + "\n}"


def test_same_work_equal_dois_are_the_same_work_whatever_the_titles():
    assert refs.same_work(art(title="Alpha beta gamma", doi="10.1/X"),
                          art(title="Completely unrelated words", doi="https://doi.org/10.1/x")) is True


def test_same_work_different_dois_are_different_works_whatever_the_titles():
    assert refs.same_work(art(title="Stacking Gaussian processes", doi="10.1/x"),
                          art(title="Stacking Gaussian processes", doi="10.1/y")) is False


@pytest.mark.parametrize("a,b", [
    ("10.1000/abc_1", "doi:10.1000/ABC\\_1"),
    ("https://dx.doi.org/10.1000/ABC_1", "10.1000/abc\\_1"),
    ("DOI:10.1000/abc_1", "http://doi.org/10.1000/abc_1"),
])
def test_same_work_compares_dois_normalised(a, b):
    assert refs.same_work(art(title="One", doi=a), art(title="Two entirely", doi=b)) is True


def test_same_work_ignores_the_keys():
    a = art(key="Smith2020", title="Stacking Gaussian processes", doi="10.1/x")
    b = art(key="totallyelse", title="Stacking Gaussian processes", doi="10.1/x")
    assert refs.same_work(a, b) is True
    assert refs.same_work(art(key="same", doi="10.1/x"), art(key="same", doi="10.1/y")) is False


def test_same_work_falls_back_to_titles_when_only_one_has_a_doi():
    assert refs.same_work(art(title="{Stacking {{Gaussian}} Processes}", doi="10.1/x"),
                          art(title="Stacking Gaussian processes")) is True
    assert refs.same_work(art(title="Stacking Gaussian processes", doi="10.1/x"),
                          art(title="Deep learning for proteins")) is False


def test_same_work_titles_that_differ_in_braces_and_case_match():
    assert refs.same_work(art(title="{Stacking {{Gaussian}} Processes}"), art(title="stacking gaussian PROCESSES")) is True


def test_same_work_title_threshold_is_a_ratio_of_90_or_more():
    # Preconditions: plain lowercase ASCII, so normalisation changes nothing.
    assert fuzz.ratio("abcdefghij", "abcdefghix") == 90.0
    assert fuzz.ratio("abcdefghi", "abcdefghx") < 90
    assert refs.same_work(art(title="abcdefghij"), art(title="abcdefghix")) is True      # exactly 90
    assert refs.same_work(art(title="abcdefghi"), art(title="abcdefghx")) is False       # 88.9
    assert refs.same_work(art(title="stacking gaussian processes"), art(title="stacking gaussian processez")) is True


def test_same_work_uses_plain_ratio_not_a_token_or_partial_ratio():
    a, b = "gaussian processes stacking", "stacking gaussian processes"
    assert fuzz.ratio(a, b) < 90 and fuzz.token_sort_ratio(a, b) == 100
    assert refs.same_work(art(title=a), art(title=b)) is False
    c, d = "stacking gaussian processes", "stacking gaussian processes for molecular property prediction"
    assert fuzz.ratio(c, d) < 90 and fuzz.partial_ratio(c, d) == 100
    assert refs.same_work(art(title=c), art(title=d)) is False


def test_same_work_unrelated_titles_are_different_works():
    assert refs.same_work(art(title="Stacking Gaussian processes"), art(title="Deep learning for proteins")) is False


def test_same_work_is_none_when_it_cannot_tell():
    nothing = "@article{k, year = {2020}}"
    assert refs.same_work(nothing, nothing) is None
    assert refs.same_work(art(title="Some title"), nothing) is None
    assert refs.same_work(nothing, art(title="Some title")) is None
    assert refs.same_work(art(doi="10.1/x"), art(title="Some title")) is None   # one DOI only, one title only
    assert refs.same_work(art(doi="10.1/x"), nothing) is None


# ---------------------------------------------------------------------------
# R6: entries
# ---------------------------------------------------------------------------

FIELDS = {"key", "type", "title", "authors", "year", "container", "doi", "line"}


def one(entry_text: str) -> dict:
    got = refs.entries(entry_text)
    assert len(got) == 1, got
    return got[0]


def test_entries_lists_only_entries_in_file_order_with_the_pinned_fields():
    got = refs.entries(MIXED)
    assert [e["key"] for e in got] == ["Smith2020", "doe2019", "who2021"]
    for e in got:
        assert set(e) == FIELDS
    smith, doe, who = got
    assert smith["type"] == "article" and doe["type"] == "book" and who["type"] == "misc"
    assert smith["title"] == "Stacking Gaussian Processes"
    assert smith["authors"] == "Smith and Jones"
    assert smith["year"] == "2020"
    assert smith["doi"] == "10.1000/abc_1"
    assert doe["authors"] == "Doe" and doe["year"] == "2019" and doe["container"] == "Verlag"
    assert doe["title"] == "Wörterbuch der Chemie"
    assert who["authors"] == "World Health Organization"
    assert who["doi"] == "" and who["container"] == ""


def test_entries_line_is_where_the_at_sign_stands():
    got = {e["key"]: e["line"] for e in refs.entries(MIXED)}
    lines = MIXED.split("\n")
    for key, line in got.items():
        assert "@" in lines[line - 1] and key in lines[line - 1], (key, line)
    assert got == {"Smith2020": 8, "doe2019": 18, "who2021": 24}


def test_entries_line_counts_crlf_lines_and_leading_blank_lines():
    text = "\r\n\r\n% c\r\n@article{a, title = {A}}\r\n\r\n\r\n  @book{b, title = {B}}\r\n"
    assert [(e["key"], e["line"]) for e in refs.entries(text)] == [("a", 4), ("b", 7)]
    assert refs.entries("@article{first, title = {X}}")[0]["line"] == 1


def test_entries_skips_string_preamble_and_comment_whatever_their_case():
    text = "@STRING{a = {b}}\n@Preamble{\"x\"}\n@Comment{c}\n@ARTICLE{Real, title = {T}}\n"
    got = refs.entries(text)
    assert [e["key"] for e in got] == ["Real"] and got[0]["type"] == "article"


def test_entries_title_is_cleaned_for_people():
    e = one(r"@article{k, title = {A \& B \_ C \% D \$ E \# F}}")
    assert e["title"] == "A & B _ C % D $ E # F"
    assert one("@article{k, title = {Pages 1990--2000 in {DNA}}}")["title"] == "Pages 1990–2000 in DNA"
    assert one("@article{k, title = {A\n\t   multi-line\n   title}}")["title"] == "A multi-line title"
    assert one("@article{k, title = {{{Nested}} {B}races}}")["title"] == "Nested Braces"


def test_entries_empty_strings_when_fields_are_absent():
    e = one("@misc{bare,\n  note = {nothing else}\n}")
    assert e == {"key": "bare", "type": "misc", "title": "", "authors": "", "year": "", "container": "",
                 "doi": "", "line": 1}


@pytest.mark.parametrize("author,short", [
    ("Smith, Jane", "Smith"),
    ("Jane Smith", "Smith"),
    ("Jane Q. Smith", "Smith"),
    ("Smith, Jane and Jones, Bo", "Smith and Jones"),
    ("Jane Smith and Bo Jones", "Smith and Jones"),
    ("Smith, Jane and Bo Jones", "Smith and Jones"),
    ("Smith, Jane and Jones, Bo and Lee, Kim", "Smith et al."),
    ("Jane Smith and Bo Jones and Kim Lee and Ann Wu", "Smith et al."),
    ("van der Berg, Jan and Lee, Kim", "van der Berg and Lee"),
    ("{{World Health Organization}}", "World Health Organization"),
    ("{{Food and Agriculture Organization}}", "Food and Agriculture Organization"),
    # The contract's own shape, `author = {{...}}`:
    ("{World Health Organization}", "World Health Organization"),
    ("{Food and Agriculture Organization}", "Food and Agriculture Organization"),
    ("{World Health Organization} and Smith, Jane", "World Health Organization and Smith"),
    ("{{Food and Agriculture Organization}} and Smith, Jane", "Food and Agriculture Organization and Smith"),
    ("Sandy Anderson and Bo Jones", "Anderson and Jones"),
    ("Smith, Jane and\n    Jones, Bo", "Smith and Jones"),
    ("Smith, Jane\tand Jones, Bo", "Smith and Jones"),
])
def test_entries_authors_short_form(author, short):
    assert one("@article{k,\n  author = {" + author + "},\n  title = {T}\n}")["authors"] == short


def test_entries_authors_fall_back_to_editor_only_without_author():
    assert one("@book{k, editor = {Doe, John}, title = {T}}")["authors"] == "Doe"
    assert one("@book{k, editor = {John Doe and Ann Roe}, title = {T}}")["authors"] == "Doe and Roe"
    assert one("@book{k, editor = {Doe, John}, author = {Smith, Jane}, title = {T}}")["authors"] == "Smith"


def test_entries_year_from_year_else_from_date():
    assert one("@article{k, year = {2020}}")["year"] == "2020"
    assert one("@article{k, year = 2019}")["year"] == "2019"
    assert one('@article{k, year = "2018"}')["year"] == "2018"
    assert one("@article{k, date = {2021-03-04}}")["year"] == "2021"
    assert one("@article{k, date = {circa 12 May 1999/2000}}")["year"] == "1999"
    assert one("@article{k, date = {2017-01-01}, year = {2016}}")["year"] == "2016"
    assert one("@article{k, title = {Published in 2015}}")["year"] == ""


def test_entries_container_is_the_first_present_in_the_pinned_order():
    # The fields stand in the file in the reverse of the contract's order.
    order = ["journal", "journaltitle", "booktitle", "publisher", "howpublished"]
    for i, want in enumerate(order):
        present = order[i:]
        fields = ",\n  ".join(f"{name} = {{From {name}}}" for name in reversed(present))
        e = one("@misc{k,\n  " + fields + "\n}")
        assert e["container"] == f"From {want}", (present, e["container"])


def test_entries_container_is_cleaned_as_title_is():
    e = one(r"@article{k, journal = {Journal of {C}hemistry \&   Physics}}")
    assert e["container"] == "Journal of Chemistry & Physics"


def test_entries_container_reads_journal_not_shortjournal():
    e = one("@article{k, shortjournal = {J. Short}, journal = {Journal Long}}")
    assert e["container"] == "Journal Long"


def test_entries_doi_is_normalised_as_doi_of():
    assert one("@article{k, DOI = {https://doi.org/10.1/AB\\_C}}")["doi"] == "10.1/ab_c"


def test_entries_lists_an_unclosed_entry_too():
    text = "@article{good, title = {Fine}}\n\n% note\n@article{broken2021,\n  title = {Never closed},\n"
    got = refs.entries(text)
    assert [e["key"] for e in got] == ["good", "broken2021"] == keys_of(text)
    assert got[1]["line"] == 4


def test_entries_of_empty_text_is_empty():
    assert refs.entries("") == []
    assert refs.entries("% only a comment\n\n") == []


# ---------------------------------------------------------------------------
# R7, R9, R10: merge_add appends
# ---------------------------------------------------------------------------

REPORT_ADD = {"added", "present", "conflicts"}


def test_merge_add_appends_after_one_empty_line_and_keeps_everything_else():
    text, report = refs.merge_add(MIXED, [NEW_A])
    assert text == appended(MIXED, [NEW_A])
    assert set(report) == REPORT_ADD
    assert report == {"added": ["brandnew2022"], "present": [], "conflicts": []}
    # Backslashes in the new entry are written as they are (no regex replacement templates).
    assert NEW_A.strip() in text and "\\1}" in text


def test_merge_add_appends_several_in_order():
    text, report = refs.merge_add(MIXED, [NEW_A, "\n" + NEW_B + "\n\n"])
    assert text == appended(MIXED, [NEW_A, NEW_B])
    assert report["added"] == ["brandnew2022", "second2023"]
    assert keys_of(text) == ["Smith2020", "doe2019", "who2021", "brandnew2022", "second2023"]


@pytest.mark.parametrize("ending", ["", "\n", "\n\n\n\n", "  \t\n \n", "\r\n", "\r\n\r\n\r\n"])
def test_merge_add_replaces_only_the_trailing_whitespace_at_the_end(ending):
    base = "% top\n@article{old, title = {Old}}"
    text, _ = refs.merge_add(base + ending, [NEW_B])
    assert text == base + "\n\n" + NEW_B + "\n"


@pytest.mark.parametrize("blank", ["", "\n", "   \n\n\t", "\r\n"])
def test_merge_add_to_blank_text_puts_nothing_before_the_first_entry(blank):
    text, report = refs.merge_add(blank, [NEW_A, NEW_B])
    assert text == NEW_A.strip() + "\n\n" + NEW_B + "\n"
    assert report["added"] == ["brandnew2022", "second2023"]


def test_merge_add_keeps_a_crlf_file_byte_for_byte():
    crlf = MIXED.replace("\n", "\r\n")
    text, _ = refs.merge_add(crlf, [NEW_B])
    assert text.startswith(crlf.rstrip())
    assert text.endswith(NEW_B + "\n") and not text.endswith("\n\n")
    assert keys_of(text) == ["Smith2020", "doe2019", "who2021", "second2023"]


def test_merge_add_keeps_a_file_ending_in_loose_text():
    base = "@article{old, title = {Old}}\n% trailing remark, not an entry\n"
    text, _ = refs.merge_add(base, [NEW_B])
    assert text == base.rstrip() + "\n\n" + NEW_B + "\n"


def test_merge_add_after_a_paren_entry():
    base = "@article(paren2001,\n  title = \"Old\"\n)\n"
    text, report = refs.merge_add(base, [NEW_B])
    assert text == base.rstrip() + "\n\n" + NEW_B + "\n"
    assert report["added"] == ["second2023"]


def test_merge_add_takes_a_new_paren_entry():
    paren = "@book(parenbook,\n  title = \"A book\"\n)"
    text, report = refs.merge_add(MIXED, [paren])
    assert text == appended(MIXED, [paren]) and report["added"] == ["parenbook"]


# ---------------------------------------------------------------------------
# R8, R9, R11: present keys, conflicts, duplicates
# ---------------------------------------------------------------------------

def test_merge_add_present_key_in_other_case_reports_the_files_spelling():
    same = "@article{smith2020,\n  title = {Something else},\n  doi = {https://doi.org/10.1000/abc_1}\n}"
    text, report = refs.merge_add(MIXED, [same])
    assert text == MIXED
    assert report == {"added": [], "present": ["Smith2020"], "conflicts": []}


def test_merge_add_present_when_it_cannot_tell():
    unknown = "@article{SMITH2020, year = {1999}}"
    text, report = refs.merge_add(MIXED, [unknown])
    assert text == MIXED
    assert report == {"added": [], "present": ["Smith2020"], "conflicts": []}


def test_merge_add_present_by_title_when_one_has_no_doi():
    by_title = "@article{Smith2020, title = {stacking gaussian processes}}"
    _, report = refs.merge_add(MIXED, [by_title])
    assert report["present"] == ["Smith2020"] and report["conflicts"] == []


def test_merge_add_same_key_different_doi_is_a_conflict_named_as_the_new_entry_spells_it():
    other = "@article{SMITH2020,\n  title = {Stacking Gaussian Processes},\n  doi = {10.1000/other}\n}"
    text, report = refs.merge_add(MIXED, [other])
    assert text == MIXED
    assert report == {"added": [], "present": [], "conflicts": ["SMITH2020"]}


def test_merge_add_same_key_different_title_and_no_doi_is_a_conflict():
    other = "@article{who2021, title = {Something unrelated about chemistry}}"
    text, report = refs.merge_add(MIXED, [other])
    assert text == MIXED and report["conflicts"] == ["who2021"]


def test_merge_add_a_conflict_does_not_stop_the_others():
    other = "@article{who2021, title = {Something unrelated about chemistry}}"
    same = "@misc{WHO2021, title = {Global report on things}}"
    text, report = refs.merge_add(MIXED, [other, NEW_B])
    assert text == appended(MIXED, [NEW_B])
    assert report == {"added": ["second2023"], "present": [], "conflicts": ["who2021"]}
    text, report = refs.merge_add(MIXED, [same, NEW_B])
    assert text == appended(MIXED, [NEW_B])
    assert report == {"added": ["second2023"], "present": ["who2021"], "conflicts": []}


def test_merge_add_duplicate_in_new_first_is_added_second_conflicts():
    first = "@article{dup2022, title = {First paper about cats}, doi = {10.1/cat}}"
    second = "@article{DUP2022, title = {First paper about cats}, doi = {10.1/dog}}"
    text, report = refs.merge_add(MIXED, [first, second])
    assert text == appended(MIXED, [first])
    assert report == {"added": ["dup2022"], "present": [], "conflicts": ["DUP2022"]}


def test_merge_add_duplicate_in_new_second_same_work_is_present_as_the_first_spells_it():
    first = "@article{dup2022, title = {First paper about cats}, doi = {10.1/cat}}"
    again = "@article{Dup2022, title = {A retitled version}, doi = {10.1/CAT}}"
    text, report = refs.merge_add("", [first, again])
    assert text == first + "\n"
    assert report == {"added": ["dup2022"], "present": ["dup2022"], "conflicts": []}


@pytest.mark.parametrize("base", [MIXED, MIXED.rstrip(), MIXED.replace("\n", "\r\n"), MIXED + "\n\n\t\n",
                                  "@article{only, title = {X}}"])
def test_merge_add_returns_the_input_identical_when_nothing_is_added(base):
    first = keys_of(base)[0]
    present = "@article{" + first.upper() + ", note = {cannot tell}}"
    assert refs.merge_add(base, [])[0] == base
    text, report = refs.merge_add(base, [present])
    assert text == base and report["present"] == [first]


def test_merge_add_does_not_change_the_list_it_is_given():
    new = [NEW_A, NEW_B, "@article{smith2020, doi = {10.1/zzz}}"]
    before = copy.deepcopy(new)
    refs.merge_add(MIXED, new)
    assert new == before


# ---------------------------------------------------------------------------
# R12, R13: refusals, and nothing added from a refused call
# ---------------------------------------------------------------------------

UNCLOSED_LAST = MIXED.rstrip() + "\n\n@article{unclosedkey2021,\n  title = {Never closed},\n  year = {2021}\n"
UNCLOSED_MIDDLE = ("@article{first2001, title = {Fine}}\n\n"
                   "@article{midbroken2002,\n  title = {Lost {brace},\n  year = {2002}\n}\n\n"
                   "@article{after2003, title = {Swallowed}}\n")


def test_unclosed_fixtures_are_unclosed_for_the_reference_reader():
    assert [(p["key"], p["closed"]) for p in bib_pieces(UNCLOSED_LAST) if p["kind"] == "entry"][-1] == \
        ("unclosedkey2021", False)
    assert [(p["key"], p["closed"]) for p in bib_pieces(UNCLOSED_MIDDLE) if p["kind"] == "entry"] == \
        [("first2001", True), ("midbroken2002", False)]


@pytest.mark.parametrize("text,key", [(UNCLOSED_LAST, "unclosedkey2021"), (UNCLOSED_MIDDLE, "midbroken2002"),
                                      ("@book(parenopen,\n  title = \"x\"\n", "parenopen")])
@pytest.mark.parametrize("new", [[], [NEW_B], ["@article{first2001, title = {Fine}}"]])
def test_merge_add_refuses_text_with_an_unclosed_entry_and_names_it(text, key, new):
    before = list(new)
    assert_raises_naming(refs.merge_add, text, new, names=key)
    assert new == before


@pytest.mark.parametrize("bad", [
    "",
    "   \n  ",
    "just some text, no entry",
    NEW_B + "\n" + "@article{another2024, title = {Two in one}}",
    "@article{opened2024,\n  title = {Never closed}\n",
    "@article(opened2025,\n  title = \"Never closed\"\n",
])
def test_merge_add_refuses_a_new_string_that_is_not_exactly_one_closed_entry(bad):
    with pytest.raises(SystemExit):
        refs.merge_add(MIXED, [bad])


@pytest.mark.parametrize("bad", [
    "",
    NEW_B + "\n\n@article{another2024, title = {Two in one}}",
    "@article{opened2024,\n  title = {Never closed}\n",
])
def test_merge_add_checks_all_of_new_before_appending_anything(bad):
    # A good entry first, then a bad one: the call raises, so nothing can have been added.
    new = [NEW_A, bad]
    with pytest.raises(SystemExit):
        refs.merge_add(MIXED, new)
    # The bad one first, then a good one: also refused.
    with pytest.raises(SystemExit):
        refs.merge_add(MIXED, [bad, NEW_A])
    # A good call afterwards behaves normally.
    assert refs.merge_add(MIXED, [NEW_A])[0] == appended(MIXED, [NEW_A])


def test_merge_add_refuses_a_bad_new_string_even_when_its_key_is_present():
    # An unclosed entry whose key the file already has: still refused, not quietly called present.
    with pytest.raises(SystemExit):
        refs.merge_add(MIXED, ["@article{Smith2020,\n  title = {Stacking Gaussian Processes}\n"])
    with pytest.raises(SystemExit):
        refs.merge_add(MIXED, ["@article{Smith2020, title = {X}}\n@article{who2021, title = {Y}}"])


def test_merge_add_refuses_a_bad_new_string_after_a_duplicate():
    first = "@article{dup2022, title = {Cats}}"
    with pytest.raises(SystemExit):
        refs.merge_add(MIXED, [first, first, "no entry here"])


# ---------------------------------------------------------------------------
# R14-R16, R18: merge_refresh replaces in place
# ---------------------------------------------------------------------------

REPORT_REFRESH = {"updated", "unchanged", "untouched", "added", "conflicts"}

# Five entries in a file with a @comment that holds a byte-for-byte copy of one of them
# (before it), a ( ) entry, tabs, loose text and odd endings.
OLD_ALPHA = "@article{Alpha2020,\n  title = {Alpha paper},\n  doi = {10.1/alpha}\n}"
REFRESH_BIB = (
    "% kept as is\n"
    "@comment{an old copy: " + OLD_ALPHA + " }\n"
    "\n"
    + OLD_ALPHA + "\n"
    "loose words between\n"
    "@book(Beta2019,\n\ttitle = \"Beta book\",\n\tdoi = \"10.1/beta\"\n)\n"
    "\n\n"
    "@string{x = {y}}\n"
    "@misc{gamma2018, title = {Gamma thing}}\n"
    "  \t\n"
    "@article{Delta2017,\n  title = {Delta paper},\n  doi = {10.1/delta}\n}\n"
    "@article{epsilon2016, title = {Epsilon paper}}"          # no newline at the end
)

FRESH_ALPHA = "\n\n@article{Alpha2020,\n\ttitle = {Alpha paper},\n\tjournal = {J. Made Up \\& Co. {\\\"o} \\1 \\g<0>},\n\tdoi = {10.1/ALPHA}\n}\n\n"
FRESH_BETA_SAME = "\n  @book(Beta2019,\n\ttitle = \"Beta book\",\n\tdoi = \"10.1/beta\"\n)  \n"
FRESH_DELTA_OTHER = "@article{Delta2017, title = {Delta paper}, doi = {10.1/not-delta}}"
FRESH_EPS = "@article{epsilon2016, title = {Epsilon paper}, year = {2016}}"


def test_refresh_fixture_reads_as_expected():
    assert keys_of(REFRESH_BIB) == ["Alpha2020", "Beta2019", "gamma2018", "Delta2017", "epsilon2016"]
    assert [p["kind"] for p in bib_pieces(REFRESH_BIB)][:2] == ["text", "comment"]
    assert all(p["closed"] for p in bib_pieces(REFRESH_BIB))
    assert entry_text(REFRESH_BIB, "Beta2019").strip() == FRESH_BETA_SAME.strip()


def test_merge_refresh_replaces_only_the_bytes_of_the_entries_it_updates():
    # fresh's keys in another case and another order than the file's.
    fresh = {"epsilon2016": FRESH_EPS, "DELTA2017": FRESH_DELTA_OTHER, "beta2019": FRESH_BETA_SAME,
             "alpha2020": FRESH_ALPHA}
    text, report = refs.merge_refresh(REFRESH_BIB, fresh)
    assert text == splice(REFRESH_BIB, {"Alpha2020": FRESH_ALPHA.strip(), "epsilon2016": FRESH_EPS})
    assert set(report) == REPORT_REFRESH
    assert report == {"updated": ["Alpha2020", "epsilon2016"], "unchanged": ["Beta2019"],
                      "untouched": ["gamma2018"], "added": [], "conflicts": ["Delta2017"]}
    # The copy inside @comment is never changed, and the file still ends without a newline.
    assert ("@comment{an old copy: " + OLD_ALPHA + " }") in text
    assert text.endswith(FRESH_EPS)
    assert keys_of(text) == keys_of(REFRESH_BIB)


def test_merge_refresh_replaces_a_paren_entry_from_its_at_to_its_closing_paren():
    fresh_beta = "@book{Beta2019, title = {Beta book, second edition}, doi = {10.1/beta}}"
    text, report = refs.merge_refresh(REFRESH_BIB, {"Beta2019": fresh_beta})
    assert text == splice(REFRESH_BIB, {"Beta2019": fresh_beta})
    assert report["updated"] == ["Beta2019"]
    assert report["untouched"] == ["Alpha2020", "gamma2018", "Delta2017", "epsilon2016"]


def test_merge_refresh_updates_when_it_cannot_tell():
    fresh_gamma = "@misc{gamma2018, howpublished = {online}}"     # no title, no doi
    text, report = refs.merge_refresh(REFRESH_BIB, {"gamma2018": fresh_gamma})
    assert text == splice(REFRESH_BIB, {"gamma2018": fresh_gamma})
    assert report["updated"] == ["gamma2018"] and report["conflicts"] == []


def test_merge_refresh_a_conflict_by_title_leaves_the_entry():
    fresh = {"gamma2018": "@misc{gamma2018, title = {Something unrelated about proteins}}"}
    text, report = refs.merge_refresh(REFRESH_BIB, fresh)
    assert text == REFRESH_BIB
    assert report["conflicts"] == ["gamma2018"] and report["updated"] == []


def test_merge_refresh_doi_decides_before_title():
    same_doi_new_title = {"Alpha2020": "@article{Alpha2020, title = {Wholly retitled work}, doi = {https://doi.org/10.1/ALPHA}}"}
    text, report = refs.merge_refresh(REFRESH_BIB, same_doi_new_title)
    assert report["updated"] == ["Alpha2020"]
    assert text == splice(REFRESH_BIB, {"Alpha2020": same_doi_new_title["Alpha2020"]})
    same_title_new_doi = {"Alpha2020": "@article{Alpha2020, title = {Alpha paper}, doi = {10.1/beta}}"}
    text, report = refs.merge_refresh(REFRESH_BIB, same_title_new_doi)
    assert text == REFRESH_BIB and report["conflicts"] == ["Alpha2020"]


def test_merge_refresh_a_different_layout_is_an_update():
    relaid = "@article{Delta2017,\n\ttitle = {Delta paper},\n\tdoi = {10.1/delta}\n}"
    text, report = refs.merge_refresh(REFRESH_BIB, {"Delta2017": relaid})
    assert text == splice(REFRESH_BIB, {"Delta2017": relaid})
    assert report["updated"] == ["Delta2017"]


def test_merge_refresh_unchanged_compares_stripped_texts():
    same_delta = "\n\n  " + entry_text(REFRESH_BIB, "Delta2017") + "\n\t\n"
    text, report = refs.merge_refresh(REFRESH_BIB, {"Delta2017": same_delta})
    assert text == REFRESH_BIB
    assert report["unchanged"] == ["Delta2017"] and report["updated"] == []


@pytest.mark.parametrize("base", [REFRESH_BIB, REFRESH_BIB.replace("\n", "\r\n"), REFRESH_BIB + "\n\n\n",
                                  REFRESH_BIB + "\n% the end\n"])
def test_merge_refresh_keeps_crlf_and_endings_around_a_replacement(base):
    fresh = "@article{Delta2017, title = {Delta paper}, doi = {10.1/delta}, year = {2017}}"
    text, _ = refs.merge_refresh(base, {"delta2017": fresh})
    assert text == splice(base, {"Delta2017": fresh})


@pytest.mark.parametrize("base", [REFRESH_BIB, REFRESH_BIB.replace("\n", "\r\n"), REFRESH_BIB + "\n\n\n", MIXED])
def test_merge_refresh_returns_the_input_identical_when_nothing_changes(base):
    first = keys_of(base)[0]
    same = {first.upper(): "\n" + entry_text(base, first) + "\n\n"}
    assert refs.merge_refresh(base, {})[0] == base
    assert refs.merge_refresh(base, {}, ())[0] == base
    assert refs.merge_refresh(base, same)[0] == base
    # A key of fresh that is in no entry adds nothing (only `extra` adds).
    text, report = refs.merge_refresh(base, {"notinfile9999": "@article{notinfile9999, title = {Not here}}"})
    assert text == base and report["added"] == [] and report["updated"] == []


def test_merge_refresh_all_untouched_lists_every_entry_in_file_order():
    _, report = refs.merge_refresh(MIXED, {})
    assert report == {"updated": [], "unchanged": [], "untouched": ["Smith2020", "doe2019", "who2021"],
                      "added": [], "conflicts": []}


def test_merge_refresh_leaves_siblings_alone():
    fresh = {"Alpha2020": FRESH_ALPHA}
    text, _ = refs.merge_refresh(REFRESH_BIB, fresh)
    for key in ["Beta2019", "gamma2018", "Delta2017", "epsilon2016"]:
        assert entry_text(text, key) == entry_text(REFRESH_BIB, key)
    assert entry_text(text, "Alpha2020") == FRESH_ALPHA.strip()


def test_merge_refresh_mixed_file_update_keeps_string_preamble_comment_and_loose_text():
    text, report = refs.merge_refresh(MIXED, {"smith2020": SMITH_FRESH})
    assert text == splice(MIXED, {"Smith2020": SMITH_FRESH})
    assert report["updated"] == ["Smith2020"] and report["untouched"] == ["doe2019", "who2021"]
    assert text.endswith("\n\n\n\n")


# ---------------------------------------------------------------------------
# R17: extra entries are added as merge_add adds them
# ---------------------------------------------------------------------------

def test_merge_refresh_adds_extra_after_the_updates():
    fresh = {"Alpha2020": FRESH_ALPHA}
    text, report = refs.merge_refresh(REFRESH_BIB, fresh, [NEW_A, NEW_B])
    assert text == appended(splice(REFRESH_BIB, {"Alpha2020": FRESH_ALPHA.strip()}), [NEW_A, NEW_B])
    assert report["added"] == ["brandnew2022", "second2023"]
    assert report["updated"] == ["Alpha2020"]


def test_merge_refresh_added_is_in_the_order_of_extra():
    text, report = refs.merge_refresh(REFRESH_BIB, {}, (NEW_B, NEW_A))
    assert report["added"] == ["second2023", "brandnew2022"]
    assert text == appended(REFRESH_BIB, [NEW_B, NEW_A])


def test_merge_refresh_extra_already_present_goes_to_no_list():
    present = "@article{ALPHA2020, title = {Alpha paper}}"
    text, report = refs.merge_refresh(REFRESH_BIB, {}, [present])
    assert text == REFRESH_BIB
    assert report["added"] == [] and report["conflicts"] == [] and report["updated"] == []
    assert report["untouched"] == ["Alpha2020", "Beta2019", "gamma2018", "Delta2017", "epsilon2016"]


def test_merge_refresh_extra_with_a_different_work_under_a_present_key_conflicts():
    other = "@article{gamma2018, title = {Unrelated protein folding study}}"
    text, report = refs.merge_refresh(REFRESH_BIB, {}, [other, NEW_B])
    assert text == appended(REFRESH_BIB, [NEW_B])
    assert report["conflicts"] == ["gamma2018"] and report["added"] == ["second2023"]


def test_merge_refresh_duplicates_in_extra_first_is_added():
    first = "@article{dupx2022, title = {Cats and their ways}, doi = {10.1/cat}}"
    second = "@article{DUPX2022, title = {Cats and their ways}, doi = {10.1/dog}}"
    text, report = refs.merge_refresh(REFRESH_BIB, {}, [first, second])
    assert text == appended(REFRESH_BIB, [first])
    assert report["added"] == ["dupx2022"]
    # R8 says a conflict is named as the new entry spells it, R14 as the file does: compare without case.
    assert [k.lower() for k in report["conflicts"]] == ["dupx2022"]


@pytest.mark.parametrize("bad", ["", "no entry", NEW_B + "\n" + NEW_B.replace("second2023", "third2024"),
                                 "@article{open2024, title = {x}\n"])
def test_merge_refresh_refuses_a_bad_extra_even_when_fresh_would_update(bad):
    with pytest.raises(SystemExit):
        refs.merge_refresh(REFRESH_BIB, {"Alpha2020": FRESH_ALPHA}, [NEW_A, bad])


@pytest.mark.parametrize("text,key", [(UNCLOSED_LAST, "unclosedkey2021"), (UNCLOSED_MIDDLE, "midbroken2002")])
@pytest.mark.parametrize("fresh,extra", [({}, ()), ({"first2001": "@article{first2001, title = {Fine, now}}"}, ()),
                                         ({}, [NEW_B])])
def test_merge_refresh_refuses_text_with_an_unclosed_entry_and_names_it(text, key, fresh, extra):
    before_f, before_e = copy.deepcopy(fresh), copy.deepcopy(extra)
    assert_raises_naming(refs.merge_refresh, text, fresh, extra, names=key)
    assert fresh == before_f and extra == before_e


def test_merge_refresh_does_not_change_the_dict_or_list_it_is_given():
    fresh = {"alpha2020": FRESH_ALPHA, "Delta2017": FRESH_DELTA_OTHER, "missing": "@misc{missing, title = {M}}"}
    extra = [NEW_A, "@article{ALPHA2020, title = {Alpha paper}}", NEW_B]
    before_f, before_e = copy.deepcopy(fresh), copy.deepcopy(extra)
    refs.merge_refresh(REFRESH_BIB, fresh, extra)
    assert fresh == before_f and list(fresh) == list(before_f)
    assert extra == before_e


def test_merge_refresh_takes_extra_as_a_tuple_and_by_default_adds_nothing():
    assert refs.merge_refresh(REFRESH_BIB, {})[0] == REFRESH_BIB
    t1, r1 = refs.merge_refresh(REFRESH_BIB, {}, (NEW_B,))
    t2, r2 = refs.merge_refresh(REFRESH_BIB, {}, [NEW_B])
    assert t1 == t2 and r1 == r2


# ---------------------------------------------------------------------------
# R20-R23: config.edit_table
# ---------------------------------------------------------------------------

SETTINGS = """\
# Scriptorium settings for this paper
title = "A paper"
library = "top-level, not zotero's"

[google]
doc = "abc"  # the doc
library = "google's own"

[notes]
text = \"\"\"
[zotero]
library = "inside a string"
\"\"\"

[ zotero ]   # Zotero link
library = "user"   # mine
library_name = "My Library"
collection = "OLDKEY12"
# a comment line in the table

[zotero.sub]
x = 1

[other]
y = "z"
"""

HEADER = "[ zotero ]   # Zotero link\n"
SUB = "[zotero.sub]\n"


def without_zotero_keys(doc: dict) -> dict:
    d = copy.deepcopy(doc)
    z = d.get("zotero")
    if isinstance(z, dict):
        for k in [k for k, v in z.items() if not isinstance(v, dict)]:
            del z[k]
        if not z:
            del d["zotero"]
    return d


def outside_is_byte_identical(before: str, after: str):
    """Everything up to the [zotero] header, and from [zotero.sub] on, is unchanged."""
    head = before[:before.index(HEADER)]
    tail = before[before.index(SUB):]
    assert after.startswith(head), "lines before the table changed"
    assert after.endswith(tail), "lines after the table changed"


def test_settings_fixture_is_valid_toml():
    doc = tomllib.loads(SETTINGS)
    assert doc["zotero"]["library"] == "user" and doc["notes"]["text"].startswith("[zotero]")


def test_edit_table_replaces_a_value_and_keeps_the_rest():
    out = config.edit_table(SETTINGS, "zotero", {"collection": "NEWKEY34"})
    doc = tomllib.loads(out)
    assert doc["zotero"]["collection"] == "NEWKEY34"
    assert doc["zotero"]["library"] == "user" and doc["zotero"]["library_name"] == "My Library"
    assert without_zotero_keys(doc) == without_zotero_keys(tomllib.loads(SETTINGS))
    outside_is_byte_identical(SETTINGS, out)
    assert 'collection = "NEWKEY34"' in out.splitlines()
    table = out[out.index(HEADER):out.index(SUB)]
    assert "# mine" in table and "# a comment line in the table" in table


def test_edit_table_adds_a_key_inside_the_table_not_in_the_sub_table():
    out = config.edit_table(SETTINGS, "zotero", {"exporter": "better-bibtex"})
    doc = tomllib.loads(out)
    assert doc["zotero"]["exporter"] == "better-bibtex"
    assert "exporter" not in doc["zotero"]["sub"] and doc["other"] == {"y": "z"}
    assert 'exporter = "better-bibtex"' in out.splitlines()
    outside_is_byte_identical(SETTINGS, out)
    assert without_zotero_keys(doc) == without_zotero_keys(tomllib.loads(SETTINGS))


def test_edit_table_removes_a_key_and_not_one_whose_name_it_begins():
    out = config.edit_table(SETTINGS, "zotero", {"library": None})
    doc = tomllib.loads(out)
    assert "library" not in doc["zotero"]
    assert doc["zotero"]["library_name"] == "My Library" and doc["zotero"]["collection"] == "OLDKEY12"
    # Other tables' `library` are untouched.
    assert doc["library"] == "top-level, not zotero's" and doc["google"]["library"] == "google's own"
    assert doc["notes"]["text"] == tomllib.loads(SETTINGS)["notes"]["text"]
    outside_is_byte_identical(SETTINGS, out)


def test_edit_table_set_and_remove_in_one_call():
    out = config.edit_table(SETTINGS, "zotero", {"library": "group:123", "collection": None, "exporter": "zotero"})
    doc = tomllib.loads(out)
    assert {k: v for k, v in doc["zotero"].items() if not isinstance(v, dict)} == \
        {"library": "group:123", "library_name": "My Library", "exporter": "zotero"}
    assert without_zotero_keys(doc) == without_zotero_keys(tomllib.loads(SETTINGS))
    outside_is_byte_identical(SETTINGS, out)


def test_edit_table_recognises_a_header_with_spaces_and_a_comment():
    out = config.edit_table(SETTINGS, "zotero", {"library": "group:9"})
    assert tomllib.loads(out)["zotero"]["library"] == "group:9"     # would raise on a second [zotero]
    assert out.count("zotero ]") == 1 and HEADER in out


def test_edit_table_removing_every_key_removes_the_header():
    text = 'a = 1\n\n[zotero]\nlibrary = "user"\ncollection = "K"\n\n[other]\ny = "z"\n'
    out = config.edit_table(text, "zotero", {"library": None, "collection": None})
    assert "[zotero]" not in out
    assert tomllib.loads(out) == {"a": 1, "other": {"y": "z"}}
    assert out.startswith("a = 1\n") and out.endswith('[other]\ny = "z"\n')


def test_edit_table_removing_every_key_removes_the_header_before_a_sub_table():
    text = '[zotero]\nlibrary = "user"\n\n[zotero.sub]\nx = 1\n'
    out = config.edit_table(text, "zotero", {"library": None})
    assert not any(line.strip().startswith("[zotero]") for line in out.splitlines())
    assert tomllib.loads(out) == {"zotero": {"sub": {"x": 1}}}
    assert out.endswith("[zotero.sub]\nx = 1\n")


def test_edit_table_adds_a_missing_table_at_the_end_after_one_empty_line():
    text = 'title = "x"\n\n[other]\ny = "z"\n'
    out = config.edit_table(text, "zotero", {"library": "user", "gone": None})
    assert out.startswith(text)
    tail = out[len(text):]
    assert tail.startswith("\n[") and out.endswith("\n") and not out.endswith("\n\n")
    assert tail.splitlines()[1].replace(" ", "") == "[zotero]"
    assert 'library = "user"' in tail.splitlines()
    doc = tomllib.loads(out)
    assert doc == {"title": "x", "other": {"y": "z"}, "zotero": {"library": "user"}}


def test_edit_table_adds_a_missing_table_to_an_empty_text():
    out = config.edit_table("", "zotero", {"exporter": "zotero"})
    assert tomllib.loads(out) == {"zotero": {"exporter": "zotero"}}
    assert out.endswith("\n") and not out.endswith("\n\n")


@pytest.mark.parametrize("value", ['say "hi"', "C:\\Users\\new", "back\\slash\"quote", "tab\there",
                                   "line\nbreak", "ünïcode ☃", "", "# not a comment", "a = b", "[zotero]"])
def test_edit_table_escapes_values_as_toml_basic_strings(value):
    out = config.edit_table(SETTINGS, "zotero", {"collection": value})
    doc = tomllib.loads(out)
    assert doc["zotero"]["collection"] == value
    assert any(line.startswith('collection = "') for line in out.splitlines())
    assert without_zotero_keys(doc) == without_zotero_keys(tomllib.loads(SETTINGS))
    outside_is_byte_identical(SETTINGS, out)


@pytest.mark.parametrize("values", [
    {},
    {"library": "user"},
    {"collection": "OLDKEY12", "library": "user"},
    {"absent": None},
    {"absent": None, "library": "user"},
])
def test_edit_table_returns_the_text_identical_when_nothing_changes(values):
    assert config.edit_table(SETTINGS, "zotero", values) == SETTINGS


def test_edit_table_no_table_and_only_removals_returns_the_text_identical():
    text = 'title = "x"\n\n[other]\ny = "z"'      # no newline at the end either
    assert config.edit_table(text, "zotero", {"library": None, "collection": None}) == text


def test_edit_table_edits_only_the_named_table():
    out = config.edit_table(SETTINGS, "google", {"library": None, "doc": "xyz"})
    doc = tomllib.loads(out)
    assert doc["google"] == {"doc": "xyz"}
    assert doc["zotero"] == tomllib.loads(SETTINGS)["zotero"]
    assert out[out.index("[notes]"):] == SETTINGS[SETTINGS.index("[notes]"):]
    assert out[:out.index("[google]")] == SETTINGS[:SETTINGS.index("[google]")]


def test_edit_table_does_not_take_a_header_inside_a_multiline_string():
    text = '[notes]\ntext = """\n[zotero]\nlibrary = "inside"\n"""\n'
    out = config.edit_table(text, "zotero", {"library": "user"})
    doc = tomllib.loads(out)
    assert doc["notes"]["text"] == '[zotero]\nlibrary = "inside"\n'
    assert doc["zotero"] == {"library": "user"}
    assert out.startswith(text)


@pytest.mark.parametrize("bad", [
    "[zotero\nlibrary = \"user\"\n",
    "[zotero]\nlibrary = \n",
    "[zotero]\nlibrary = \"user\"\nlibrary = \"twice\"\n",
    "[zotero]\na = 1\n[zotero]\nb = 2\n",
    "title = 'unterminated\n",
])
@pytest.mark.parametrize("values", [{"library": "group:1"}, {"library": None}, {}])
def test_edit_table_refuses_text_that_is_not_toml(bad, values):
    with pytest.raises(SystemExit):
        config.edit_table(bad, "zotero", values)


def test_edit_table_a_table_it_created_at_the_end_can_be_edited_again_and_removed():
    # R21 puts a new table last, so later calls edit a table that ends the file.
    original = '# settings\ntitle = "x"\n\n[other]\ny = "z"\n'
    base = tomllib.loads(original)
    t1 = config.edit_table(original, "zotero", {"exporter": "zotero"})
    assert t1.startswith(original) and tomllib.loads(t1) == {**base, "zotero": {"exporter": "zotero"}}
    t2 = config.edit_table(t1, "zotero", {"library": "group:7", "collection": "ABCD2345"})
    assert t2.startswith(original)
    assert tomllib.loads(t2) == {**base, "zotero": {"exporter": "zotero", "library": "group:7", "collection": "ABCD2345"}}
    t3 = config.edit_table(t2, "zotero", {"library": None, "collection": None})
    assert t3.startswith(original) and tomllib.loads(t3) == {**base, "zotero": {"exporter": "zotero"}}
    assert config.edit_table(t3, "zotero", {"exporter": "zotero"}) == t3
    t4 = config.edit_table(t3, "zotero", {"exporter": None})
    assert tomllib.loads(t4) == base
    assert "zotero" not in t4
    assert t4.startswith(original.rstrip())


def test_edit_table_last_table_without_a_newline_at_the_end():
    text = 'a = 1\n\n[zotero]\nlibrary = "user"'
    out = config.edit_table(text, "zotero", {"collection": "K1"})
    assert tomllib.loads(out) == {"a": 1, "zotero": {"library": "user", "collection": "K1"}}
    out = config.edit_table(text, "zotero", {"library": "group:3"})
    assert tomllib.loads(out) == {"a": 1, "zotero": {"library": "group:3"}}
    assert out.startswith("a = 1\n\n[zotero]\n")


@pytest.mark.parametrize("line", ['library="old"', "library = 'old'", "  library = \"old\"", "\tlibrary\t=\t'old'  # c",
                                  '"library" = "old"'])
def test_edit_table_replaces_a_key_however_it_is_written(line):
    text = "[zotero]\n" + line + '\ncollection = "K"\n\n[other]\ny = "z"\n'
    out = config.edit_table(text, "zotero", {"library": "group:5"})
    assert tomllib.loads(out) == {"zotero": {"library": "group:5", "collection": "K"}, "other": {"y": "z"}}
    assert out.endswith('[other]\ny = "z"\n')
    removed = config.edit_table(text, "zotero", {"library": None})
    assert tomllib.loads(removed) == {"zotero": {"collection": "K"}, "other": {"y": "z"}}


def test_edit_table_does_not_take_a_line_inside_a_kept_multiline_value_for_a_key():
    text = '[zotero]\nnote = """\nlibrary = "decoy"\n"""\nlibrary = "user"\n'
    note = tomllib.loads(text)["zotero"]["note"]
    out = config.edit_table(text, "zotero", {"library": "group:8"})
    assert tomllib.loads(out)["zotero"] == {"note": note, "library": "group:8"}
    out = config.edit_table(text, "zotero", {"library": None})
    assert tomllib.loads(out)["zotero"] == {"note": note}


# ---------------------------------------------------------------------------
# Not pinned by the contract (kept apart; each says what it assumes)
# ---------------------------------------------------------------------------

def test_unpinned_title_of_reduces_simple_latex_commands_to_their_text():
    # R4 names \emph, \textit and \& but pins only the Gaussian example; assumed: `\emph{X}` -> X.
    plain = refs.title_of("@article{k, title = {E. coli growth in salt and sugar}}")
    assert refs.title_of(r"@article{k, title = {\emph{E. coli} growth in salt \& sugar}}") == \
        refs.title_of("@article{k, title = {E. coli growth in salt & sugar}}")
    assert refs.title_of(r"@article{k, title = {\textit{E. coli} growth in salt and sugar}}") == plain
    assert refs.title_of(r"@article{k, title = {\emph{E. coli} growth in salt and sugar}}") == plain


def test_unpinned_title_of_field_name_in_any_case():
    # R3 says "field name in any case" for doi only; assumed the same for title (BibTeX's rule).
    assert refs.title_of("@article{k, TITLE = {Some Title}}") == "some title"


def test_unpinned_edit_table_does_not_change_the_dict_it_is_given():
    # R19 names only merge_add and merge_refresh; a function that edits the caller's dict
    # would still be a surprise.
    values = {"library": "user", "collection": None}
    before = dict(values)
    config.edit_table(SETTINGS, "zotero", values)
    assert values == before
