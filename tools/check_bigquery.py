"""Syntax-check ```bigquery blocks with SQLGlot. Reads JSON [{line, section, code}] on stdin.

SQLGlot is a parser, not BigQuery: passing means "parses as GoogleSQL", not "runs".
Blocks whose first line contains `-- sqlglot: skip` are not checked (features SQLGlot does not parse yet).
"""
import json
import logging
import sys

import sqlglot
from sqlglot.errors import ParseError, TokenError

logging.getLogger("sqlglot").setLevel(logging.ERROR)  # silence 'falling back to Command' warnings

blocks = json.load(sys.stdin)
for b in blocks:
    if "sqlglot: skip" in b["code"].split("\n", 1)[0]:
        continue
    try:
        sqlglot.parse(b["code"], read="bigquery", error_level=sqlglot.ErrorLevel.RAISE)
    except (ParseError, TokenError) as e:
        msg = str(e).split("\n")[0][:200]
        print(f"BIGQUERY PARSE FAILED  [{b['section']}] line {b['line']}: {msg}")
