# SQL Practice Reader: project notes

A single-page app for practising SQL. The left pane shows **one subsection at a time** from the chapters in `SQL-concepts/`. The right pane is a SQL editor that runs **PostgreSQL 19 in the browser** (PGlite, WebAssembly) against a small sample database. You read a step, write your own queries, run them, and move on.

It follows the design of [python-refresher-and-practice-webapp](https://github.com/srimugunthan/python-refresher-and-practice-webapp): same layout, navigation, hidden table of contents and local storage, with Pyodide replaced by PGlite.

## 1. Running it

```
python3 build_content.py              # after editing any chapter: rebuilds content.js
python3 -m http.server 8000           # in this folder
open http://localhost:8000/
```

Opening `index.html` directly from disk does not work: browsers do not start module workers for `file://` pages. The first load downloads PostgreSQL (about 15 MB) from jsDelivr. PostGIS (about 20 MB) and pgTAP download only in the chapters that use them.

## 2. Files

| File | Role |
|---|---|
| `index.html`, `style.css`, `app.js` | the page: reader, editor (CodeMirror 5, PostgreSQL mode), TOC, state |
| `worker.js` | module Web Worker: PGlite, the seeded sample database, extensions |
| `engine.mjs` | shared by the worker and `tools/run_chapter.mjs`: statement splitter, psql-style result tables, NOTICE/ERROR formatting |
| `build_content.py` | chapters → `content.js` / `content.json` (steps, chapter flags, the seed SQL) |
| `content.js` | generated: `window.CONTENT` (chapters and steps) and `window.SEED` (`seed/seed_postgres.sql`) |
| `SQL-concepts/*.md` | the chapters (0 = the sample database, 1–21 = Part 1) |
| `seed/` | the sample database for PostgreSQL and BigQuery |
| `tools/run_chapter.mjs` | runs every example of a chapter in Node and writes the real outputs into the markdown |
| `tools/check_bigquery.py` | syntax-checks BigQuery blocks with SQLGlot |
| `tools/browser_check.mjs` | runs every example **in the app**, in headless Chrome, and compares with the notes; writes `compat_report.md` |

## 3. Content model

- **Step** = one `##` section with its `###` children. Steps over 400 lines would be split at `###` (none are, today). The `Contents` list is dropped (the TOC replaces it). Exercises, Cheat sheet and Common mistakes steps get a badge.
- Chapter-specific notes between the H1 and the Contents list (such as "run the sections in order") are shown above the chapter's first step.
- Code fences: ` ```sql ` runs; ` ```sql error ` is expected to fail; ` ```sql norun ` is shown but not run in the notes; ` ```bigquery ` is for reading only. A bare fence right after a PostgreSQL block is its output and is labelled **Output**.
- Per chapter: `sequential` (from `<!-- sequential -->`), `exts` (extensions its examples create), `intro`. Per step: `sql`, the runnable blocks with their expected-error flag.

## 4. Database behaviour

- **One database per chapter.** The first run in a chapter starts from a fresh copy of the sample data; later runs in that chapter keep their changes, like one `psql` session. Moving to another chapter starts a fresh copy again (with a note in the output).
- **Reset DB** restores the original data. The seeded data directory is kept in the worker, so a reset takes a moment.
- **Replay earlier steps** resets the database and runs every runnable example of the chapter's earlier steps, then reports how many raised the errors the notes expect and any unexpected ones. Sequential chapters (13, 14, 16, 17, 18) mark the button and show "Builds on earlier steps".
- **Run selection**: with text selected, Run runs only the selection.
- **Statements run one at a time**, so an error does not stop the rest (as in `psql` without `ON_ERROR_STOP`). Errors and hints are red, notices amber. Statements without output (DDL, `SET`) show their command tag in grey.
- **Stop / timeout** (30 s; 3 minutes for a replay) terminate the worker and start a new one: the database restarts from the sample data, and the output says so.
- **Extensions**: `btree_gist`, `citext`, `pg_trgm`, `pgcrypto` and `tablefunc` load with every database. A chapter's own extensions (PostGIS for chapters 2 and 20, pgTAP for 21) load when you first run something in it. A `CREATE EXTENSION` of any other PGlite extension in your code restarts the database with it loaded. `pgvector` is not available in PGlite.
- **State** in `localStorage`, keys prefixed `sqlpr:` (so it can share an origin with the Python reader): `buffer:<stepId>`, `done:<stepId>`, `lastStep`, `theme`, `splitPct`.

## 5. Verification

- `node tools/run_chapter.mjs SQL-concepts/*.md`: every example of every chapter runs in Node and its output is written into the notes (each section is also re-run on a fresh database to catch hidden dependencies).
- `node tools/browser_check.mjs` (with the folder served on port 8765): every runnable example is typed into the app's editor in headless Chrome, in chapter order, and its output is compared with the notes. Last run: **542 blocks, 542 match** (`compat_report.md`).
- The differences found on the way were environment-specific, not app bugs: for example `pg_settings.source` for `shared_buffers` is "configuration file" in the browser build and "default" in Node, so chapter 19 no longer shows those two settings.

## 6. Known limits

- PGlite is a single-connection PostgreSQL: concurrency (locks, isolation anomalies between sessions) cannot be demonstrated. Part 2 of the concept list covers it in prose.
- Case-insensitive ICU collations do not work in PGlite (chapter 1 explains this and uses `citext`).
- BigQuery examples cannot run. They were syntax-checked with SQLGlot.
- Loading a new extension from your own code restarts the database (earlier changes in that chapter are lost); the output says so.

## 7. Later ideas

- "Check" buttons for exercises, with expected results.
- A "Run this example" button on each block, with a diff against the notes' output.
- A schema browser panel (tables, columns, row counts) next to the editor.
- Persist the database between visits (PGlite can store its data in IndexedDB).
- Part 2 reading chapters in the same reader, marked as read-only.
