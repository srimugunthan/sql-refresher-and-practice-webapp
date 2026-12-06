#!/usr/bin/env python3
"""Build content.js (and content.json) for the SQL Practice Reader from the SQL-concepts chapters.

Step = one `##` section with its `###` children. Steps over MAX_LINES are split at `###`.
The parser tracks code-fence state, so `#` and `--` lines inside fences are never headings.

Per chapter it also records:
  sequential  the chapter contains <!-- sequential --> (its steps build on earlier steps)
  intro       chapter-specific notes between the H1 and the Contents list (shown on its first step)
  exts        extensions created by the chapter's runnable examples (the app preloads them)
Per step:
  sql         the runnable ```sql / ```sql error blocks, in order, as {code, error} (used by "Replay earlier steps")

Usage: python3 build_content.py
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).parent
SRC = ROOT / "SQL-concepts"
SEED = ROOT / "seed" / "seed_postgres.sql"
MAX_LINES = 400
BADGES = [("exercises", "Exercises"), ("cheat sheet", "Cheat sheet"), ("common mistakes", "Common mistakes")]
FENCE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")
STANDARD_HEADER = "Every PostgreSQL example here was run on"


def split_headings(lines, level):
    """[(title, body_lines)] for headings of exactly `level` '#'. Text before the first heading has title None."""
    prefix = "#" * level + " "
    out, cur_title, cur, fence = [], None, [], None
    for line in lines:
        m = FENCE.match(line)
        if m:
            tok = m.group(1)
            if fence is None:
                fence = tok[0]
            elif tok[0] == fence and not m.group(2).strip():
                fence = None
        if fence is None and not m and line.startswith(prefix):
            out.append((cur_title, cur))
            cur_title, cur = line[len(prefix):].strip(), []
        else:
            cur.append(line)
    out.append((cur_title, cur))
    return out


def code_blocks(md):
    """[(info, code)] for every fenced block of a markdown string."""
    blocks, lines, i = [], md.split("\n"), 0
    while i < len(lines):
        m = FENCE.match(lines[i])
        if m:
            tok, info = m.group(1), m.group(2).strip()
            j = i + 1
            while j < len(lines) and lines[j].strip() != tok:
                j += 1
            blocks.append((info, "\n".join(lines[i + 1:j])))
            i = j
        i += 1
    return blocks


def runnable_sql(md):
    out = []
    for info, code in code_blocks(md):
        words = info.split()
        if words and words[0] == "sql" and "norun" not in words[1:]:
            out.append({"code": code, "error": "error" in words[1:]})
    return out


def strip_num(t):
    return re.sub(r"^\d+\.\s*", "", t)


def badge(title):
    low = title.lower()
    for key, name in BADGES:
        if key in low:
            return name
    return None


def chapter_title(h1):
    t = re.sub(r":\s*A Hands-On Tutorial\s*$", "", h1).strip()
    return t[4:] if t.startswith("SQL ") else t


def intro_of(head_lines):
    """Chapter-specific notes from the text before the first `##`: drop the H1, the standard header, the Contents list."""
    keep, in_contents = [], False
    for line in head_lines:
        s = line.strip()
        if line.startswith("# ") or s.startswith(STANDARD_HEADER) or s in ("---", "<!-- sequential -->"):
            continue
        if s == "**Contents**":
            in_contents = True
            continue
        if in_contents and (re.match(r"^\d+\.\s", s) or not s):
            continue
        in_contents = False
        keep.append(line)
    return "\n".join(keep).strip()


EXT_RE = re.compile(r"create\s+extension\s+(?:if\s+not\s+exists\s+)?\"?([a-z_][a-z0-9_]*)", re.I)


def build():
    chapters = []
    files = sorted((p for p in SRC.glob("*.md") if re.match(r"\d+_sql_", p.name)),
                   key=lambda p: int(p.name.split("_")[0]))
    for f in files:
        num = int(f.name.split("_")[0])
        text = f.read_text(encoding="utf-8")
        lines = text.split("\n")
        h1 = next((l[2:].strip() for l in lines if l.startswith("# ")), f.stem)
        parts_h2 = split_headings(lines, 2)
        head = parts_h2[0][1] if parts_h2 and parts_h2[0][0] is None else []
        sections = [s for s in parts_h2 if s[0] is not None]
        steps = []
        for st, body in sections:
            if st.lower().strip() == "contents":
                continue
            while body and body[-1].strip() in ("", "---"):
                body.pop()
            subs = split_headings(body, 3)
            parts = []
            if len(body) > MAX_LINES and len(subs) > 2:
                intro = subs[0][1]
                cur_b, n, chunks = list(intro), len(intro), []
                for sub_t, sub_b in subs[1:]:
                    size = len(sub_b) + 1
                    if n + size > MAX_LINES and n > 0 and cur_b:
                        chunks.append(cur_b)
                        cur_b, n = [], 0
                    cur_b += ["### " + sub_t] + sub_b
                    n += size
                if cur_b:
                    chunks.append(cur_b)
                for k, c in enumerate(chunks):
                    parts.append((f"{st} (part {k + 1}/{len(chunks)})" if len(chunks) > 1 else st, c))
            else:
                parts.append((st, body))
            for pt, pb in parts:
                md = f"## {pt}\n" + "\n".join(pb).strip("\n") + "\n"
                steps.append({"id": f"{num}.{len(steps) + 1}", "title": strip_num(pt),
                              "badge": badge(st), "md": md, "sql": runnable_sql(md)})
        exts = sorted({m.group(1).lower() for s in steps for b in s["sql"] for m in EXT_RE.finditer(b["code"])})
        chapters.append({"num": num, "title": chapter_title(h1), "file": f.name,
                         "sequential": "<!-- sequential -->" in text,
                         "intro": intro_of(head), "exts": exts, "steps": steps})
    return chapters


def check(chapters):
    problems = total = blocks = 0
    for c in chapters:
        lens = [s["md"].count("\n") for s in c["steps"]]
        total += len(c["steps"])
        blocks += sum(len(s["sql"]) for s in c["steps"])
        flags = ("seq " if c["sequential"] else "") + (",".join(c["exts"]) if c["exts"] else "")
        print(f"ch{c['num']:>2} {c['title'][:36]:<36} steps={len(lens):>2} max_lines={max(lens):>4} {flags}")
        for s in c["steps"]:
            if not s["title"].strip():
                print("  EMPTY TITLE", s["id"]); problems += 1
            if len(s["md"].strip().splitlines()) < 2:
                print("  EMPTY BODY", s["id"], s["title"]); problems += 1
            fence = None
            for n, line in enumerate(s["md"].split("\n")):
                m = FENCE.match(line)
                if m:
                    if fence is None:
                        fence = m.group(1)[0]
                    elif fence == m.group(1)[0] and not m.group(2).strip():
                        fence = None
                elif fence is None and n > 0 and line.startswith("## "):
                    print("  STRAY H2", s["id"], line); problems += 1
            if fence is not None:
                print("  UNBALANCED FENCE", s["id"]); problems += 1
    print(f"total chapters={len(chapters)} steps={total} runnable sql blocks={blocks} problems={problems}")
    return problems


if __name__ == "__main__":
    ch = build()
    bad = check(ch)
    data = json.dumps(ch, ensure_ascii=False)
    seed = json.dumps(SEED.read_text(encoding="utf-8"), ensure_ascii=False)
    (ROOT / "content.json").write_text(data, encoding="utf-8")
    (ROOT / "content.js").write_text(f"window.CONTENT = {data};\nwindow.SEED = {seed};\n", encoding="utf-8")
    sys.exit(1 if bad else 0)
