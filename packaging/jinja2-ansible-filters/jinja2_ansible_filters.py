"""Jinja filters for the Scriptorium paper template history, v0.1.0 onwards."""
import json
import re
import time

import yaml
from jinja2.ext import Extension


def to_nice_yaml(answers):
    return yaml.safe_dump(answers, sort_keys=True, indent=4, allow_unicode=True,
                          default_flow_style=False)


def regex_replace(value, pattern, replacement):
    return re.sub(pattern, replacement, value)


def regex_search(value, pattern):
    match = re.search(pattern, value)
    return match.group() if match else None


class AnsibleCoreFiltersExtension(Extension):
    """Expose the extension name Copier loads for every template."""

    def __init__(self, environment):
        super().__init__(environment)
        environment.filters.update(to_json=json.dumps, to_nice_yaml=to_nice_yaml,
                                   regex_replace=regex_replace, regex_search=regex_search,
                                   strftime=time.strftime)
