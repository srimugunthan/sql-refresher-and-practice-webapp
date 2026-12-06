"""Print each ```sql block's first line and its captured output, compactly, for review.

python3 tools/show_outputs.py SQL-concepts/2_sql_data_types.md [max_lines_per_output]
"""
import re
import sys

md = open(sys.argv[1]).read()
limit = int(sys.argv[2]) if len(sys.argv) > 2 else 40
section = ""
for m in re.finditer(r"^## ([^\n]*)$|```sql([^\n]*)\n(.*?)\n```\n```\n(.*?)\n```", md, re.S | re.M):
    if m.group(1):
        section = m.group(1)
        print(f"\n######## {section}")
        continue
    first = m.group(3).split("\n")[0][:100]
    out = m.group(4).split("\n")
    print(f">> {first}{'   [' + m.group(2).strip() + ']' if m.group(2).strip() else ''}")
    print("\n".join(out[:limit]) + (f"\n   ... (+{len(out) - limit} lines)" if len(out) > limit else ""))
