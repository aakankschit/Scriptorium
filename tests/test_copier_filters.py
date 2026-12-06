"""Output used in the paper files and Copier's saved answers, v0.1.0–v0.4.0."""
from importlib.metadata import distribution
import time

from jinja2 import Environment
import pytest


@pytest.fixture
def filters():
    env = Environment(extensions=["jinja2_ansible_filters.AnsibleCoreFiltersExtension"])
    return env.filters


def test_resolves_scriptorium_distribution():
    package = distribution("jinja2-ansible-filters")
    assert package.version == "1.3.2+scriptorium"
    assert package.metadata["License-Expression"] == "MIT"


def test_json_in_front_matter(filters):
    assert filters["to_json"]('Résumé: "Café"\nLine 2', ensure_ascii=False) == (
        '"Résumé: \\"Café\\"\\nLine 2"'
    )


def test_copier_answers_yaml(filters):
    answers = {"title": 'Café: "A"\nLine 2', "include_si": True, "details": {"z": 3, "a": "yes"},
               "_commit": "v0.2.0", "author_name": "Jane Doe"}
    assert filters["to_nice_yaml"](answers) == (
        "_commit: v0.2.0\nauthor_name: Jane Doe\ndetails:\n    a: 'yes'\n    z: 3\n"
        "include_si: true\ntitle: 'Café: \"A\"\n\n    Line 2'\n"
    )


def test_profile_and_question_regexes(filters):
    profile = 'name = "Journal"\nwidth = 5\n# Comments\n[guidelines]\na = 1\n'
    replace = filters["regex_replace"]
    trimmed = replace(profile, r"(?s)\n(#[^\n]*\n)*\[guidelines\].*$", "\n")
    assert replace(trimmed, r"(?m)^name = .*\n", "") == "width = 5\n"
    assert replace("café: déjà", "[^a-z0-9]+", "-") == "caf-d-j-"
    search = filters["regex_search"]
    assert search("Python 3.13", r"3\.\d+") == "3.13"
    assert search("3.x", r"^3\.\d+$") is None


def test_status_date(filters):
    before = time.strftime("%Y-%m-%d")
    date = filters["strftime"]("%Y-%m-%d")
    assert date in (before, time.strftime("%Y-%m-%d"))
