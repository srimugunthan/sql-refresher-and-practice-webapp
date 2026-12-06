# SQL Refresher and Practice

A hands-on SQL tutorial you work through in your browser. Read one short step on the left, then write and run your own queries on the right, against a real **PostgreSQL 19** database that runs inside the page. Nothing to install and no server to set up: the database runs in your browser, and nothing you type is sent anywhere.

The tutorial has 22 chapters, from `SELECT` basics to window functions, indexing, query plans, security and testing. Every example was run, and the outputs shown are real. BigQuery versions of the examples are included for reading (they cannot be run here).

## What you need

- A recent desktop browser: Chrome, Edge, Firefox or Safari.
- Python 3, only to serve the folder locally (it is preinstalled on macOS and most Linux systems).
- An internet connection the first time: the page downloads PostgreSQL (about 15 MB) from a CDN. Chapters 2 and 20 also download PostGIS (about 20 MB), and chapter 21 downloads pgTAP.

## Start the tutorial

1. **Get the files.** Clone or download this repository, then open a terminal in its folder:

   ```
   cd sql-refresher
   ```

2. **Start a local web server** in that folder:

   ```
   python3 -m http.server 8000
   ```

   Leave this terminal open while you use the tutorial.

3. **Open the tutorial** in your browser at **http://localhost:8000/**

4. **Wait for "PostgreSQL 19.0 ready"** next to the Run button (a few seconds on the first visit).

5. **Start with chapter 0, "The Sample Database".** It introduces the small shop database (customers, products, orders, order items, employees, events) that every chapter uses.

To stop, close the browser tab and press `Ctrl+C` in the terminal. Next time, repeat steps 2 and 3. The tutorial reopens at the step where you stopped.

> **Why not just double-click `index.html`?** Browsers block the in-page database for files opened straight from disk (`file://`), so the page has to be served, as in step 2. If port 8000 is taken, use another number, for example `python3 -m http.server 8080` and http://localhost:8080/.

## How to use it

| To | Do this |
|---|---|
| Run your query | **▶ Run** or `Ctrl+Enter` (`Cmd+Enter` on a Mac). Select some text first to run only that part. |
| Try an example from the notes | Hover over a code block and click **Copy to editor**, or **Copy all code** for the whole step. |
| Move between steps | **Prev** / **Next**, or `Alt+←` / `Alt+→` |
| Jump anywhere | **☰** or `Ctrl+K` opens the table of contents, with search |
| Track progress | Tick **Mark done**; the TOC shows ✓ and the bar at the top fills up |
| Undo your changes to the data | **Reset DB** brings back the original sample data |
| Stop a slow query | **■ Stop** (queries are also stopped after 30 seconds) |
| Set up a later step | **Replay earlier steps** (see below) |

**How the database behaves:**

- Each chapter starts with a **fresh copy** of the sample data. Within a chapter, your changes carry over from step to step, as in a normal database session.
- Some chapters build on their earlier steps. For example, a table created in step 2 is used in step 5. These steps show **"Builds on earlier steps"**. If you jump straight into one, click **Replay earlier steps** first: it runs the chapter's earlier examples, so the database is in the state the step expects.
- Statements run one at a time, so an error does not stop the rest. Errors are shown in red, notices in amber.
- Stopping a query restarts the database from the sample data.
- Your code for each step, your progress and your theme are saved in your browser. Use the same browser to keep them.

**Code blocks in the notes are labelled:**

- **PostgreSQL**: runs as shown.
- **raises an error**: the error is the lesson.
- **not run in the notes**: a template or fragment.
- **BigQuery**: for reading only.
- **Output**: what the example printed.

## Chapters

| # | Chapter | # | Chapter |
|---|---|---|---|
| 0 | The Sample Database | 11 | Data Definition (DDL) |
| 1 | Setup & Fundamentals | 12 | Data Manipulation (DML) |
| 2 | Data Types | 13 | Data Modelling |
| 3 | Operators & Expressions | 14 | Views & Programmability |
| 4 | Querying Basics | 15 | Transactions |
| 5 | Built-in Functions | 16 | Indexing & Physical Design |
| 6 | Joins & Set Operations | 17 | Performance & Query Optimization |
| 7 | Aggregation & Grouping | 18 | Security & Access Control |
| 8 | Subqueries & CTEs | 19 | Catalogs & Metadata |
| 9 | Window Functions | 20 | Advanced Analytics & Extensions |
| 10 | Nested & Semi-structured Data | 21 | Testing |

Each chapter ends with **Common mistakes**, **Exercises** and a **Cheat sheet**. The chapters are also plain markdown files in [`SQL-concepts/`](SQL-concepts/), readable on GitHub without the app. The full topic list, including concepts covered only in prose, is in [`sql-concepts-list-postgresql-bigquery.md`](sql-concepts-list-postgresql-bigquery.md).

## Troubleshooting

- **The status says "Database worker failed to load".** You opened the file from disk: use the local server (step 2). If you are already using the server, check that your network allows `cdn.jsdelivr.net`.
- **The first load is slow.** PostgreSQL is downloading. Later visits use the browser cache.
- **"relation … does not exist" on a later step.** The step needs objects from earlier steps: click **Replay earlier steps**.
- **Everything is in a strange state.** Click **Reset DB**.
- **A concurrency example (locks, two sessions) cannot be reproduced.** The in-browser database allows one connection only. Those topics are explained in prose.

## For maintainers

After editing a chapter, run its examples, write the real outputs into the markdown, and rebuild the app content:

```
cd tools && npm install && cd ..                       # once
node tools/run_chapter.mjs SQL-concepts/9_sql_window_functions.md
python3 build_content.py
```

To check every example inside the app itself (headless Chrome), serve the folder on port 8765 and run:

```
node tools/browser_check.mjs
```

This writes [`compat_report.md`](compat_report.md). See [`project.md`](project.md) for the design and file layout.
