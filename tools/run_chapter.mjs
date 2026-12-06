// Runs the SQL examples in chapter markdown files and writes real outputs back.
//
//   node tools/run_chapter.mjs SQL-concepts/4_sql_querying_basics.md [more.md ...]
//   node tools/run_chapter.mjs --check SQL-concepts/*.md     (report only, do not rewrite)
//
// Fence conventions in the chapters:
//   ```sql            PostgreSQL, run on PGlite (PostgreSQL 19). Output goes in the bare ``` block right after it.
//   ```sql error      as above, but the block is expected to raise an error.
//   ```sql norun      PostgreSQL shown but not run (templates, fragments, multi-session demos).
//   ```bigquery       GoogleSQL. Not run (no BigQuery here); syntax-checked with SQLGlot by check_bigquery.py.
//   <!-- sequential -->  anywhere in a chapter: its sections build on each other (no independence check).
//
// Every chapter runs in one database seeded from seed/seed_postgres.sql; blocks run in order, like one psql session.
// Each "## " section is also re-run on a fresh seeded database; differences are reported as section dependencies.

import { PGlite } from "@electric-sql/pglite";
import * as contrib from "./pglite_extensions.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED = readFileSync(join(HERE, "..", "seed", "seed_postgres.sql"), "utf8");
// splitStatements / runStatement are shared with the web app (engine.mjs), so the app prints the same output.
import { splitStatements, runStatement } from "../engine.mjs";

let template = null; // seeded data directory, dumped once and cloned for every fresh database
async function newDb() {
  if (!template) {
    const db = await PGlite.create({ extensions: contrib.all });
    await db.exec(SEED);
    template = await db.dumpDataDir("none");
    await db.close();
  }
  const db = await PGlite.create({ extensions: contrib.all, loadDataDir: template });
  await db.exec("SET TimeZone = 'UTC'");
  return db;
}

// ---------- markdown parsing ----------
const FENCE = /^(`{3,})(.*)$/;
function parse(md) {
  const lines = md.split("\n");
  const blocks = []; // {lang, flags, start, end (index of closing fence), code}
  let section = "(intro)";
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE.exec(lines[i]);
    if (!m) { if (lines[i].startsWith("## ")) section = lines[i].slice(3).trim(); continue; }
    const info = m[2].trim().split(/\s+/);
    let j = i + 1;
    while (j < lines.length && !(lines[j].startsWith(m[1]) && lines[j].trim() === m[1])) j++;
    blocks.push({ lang: info[0] || "", flags: info.slice(1), start: i, end: j, code: lines.slice(i + 1, j).join("\n"), section });
    i = j;
  }
  return { lines, blocks };
}

async function runBlocks(db, blocks) {
  const res = new Map();
  for (const b of blocks) {
    const outs = []; let failed = false;
    for (const stmt of splitStatements(b.code)) {
      const r = await runStatement(db, stmt);
      if (r.text) outs.push(r.text);
      failed ||= r.failed;
    }
    res.set(b, { text: outs.join("\n\n"), failed });
  }
  return res;
}

async function processFile(path, write) {
  const md = readFileSync(path, "utf8");
  const { lines, blocks } = parse(md);
  const sqlBlocks = blocks.filter((b) => b.lang === "sql" && !b.flags.includes("norun"));
  const problems = [];

  const db = await newDb();
  const results = await runBlocks(db, sqlBlocks);
  await db.close();

  for (const b of sqlBlocks) {
    const r = results.get(b);
    const expectErr = b.flags.includes("error");
    if (r.failed && !expectErr) problems.push(`UNEXPECTED ERROR  [${b.section}] line ${b.start + 1}\n    ${b.code.split("\n")[0]}\n    ${r.text.split("\n").filter((l) => /^(ERROR|DETAIL|HINT)/.test(l)).join("\n    ")}`);
    if (!r.failed && expectErr) problems.push(`EXPECTED AN ERROR, GOT NONE  [${b.section}] line ${b.start + 1}`);
  }

  // section independence: re-run each section on a fresh database.
  // Chapters marked <!-- sequential --> build on earlier sections by design; the app must replay earlier blocks.
  const bySection = new Map();
  if (!md.includes("<!-- sequential -->")) for (const b of sqlBlocks) { if (!bySection.has(b.section)) bySection.set(b.section, []); bySection.get(b.section).push(b); }
  for (const [sec, bs] of bySection) {
    const fresh = await newDb();
    const r2 = await runBlocks(fresh, bs);
    await fresh.close();
    for (const b of bs) {
      const a = results.get(b).text, c = r2.get(b).text;
      const norm = (s) => s.replace(/\b\d+(\.\d+)? ms\b/g, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "uuid")
        .replace(/^NOTICE:  .* (already exists|does not exist), skipping\n*/gm, "").trim();
      if (norm(a) !== norm(c)) {
        const al = norm(a).split("\n"), cl = norm(c).split("\n");
        const k = al.findIndex((l, i) => l !== cl[i]);
        problems.push(`SECTION DEPENDS ON EARLIER SECTIONS  [${sec}] line ${b.start + 1}\n    in chapter order: ${al[k] ?? "(end)"}\n    on a fresh db:    ${cl[k] ?? "(end)"}`);
      }
    }
  }

  // write outputs back (bottom-up so indices stay valid)
  const out = lines.slice();
  for (const b of [...sqlBlocks].reverse()) {
    const text = results.get(b).text;
    const next = b.end + 1;
    const hasOut = next < out.length && out[next] === "```";
    let outEnd = -1;
    if (hasOut) { outEnd = next + 1; while (outEnd < out.length && out[outEnd] !== "```") outEnd++; }
    const replacement = text ? ["```", ...text.split("\n"), "```"] : [];
    if (hasOut) out.splice(next, outEnd - next + 1, ...replacement);
    else if (replacement.length) out.splice(next, 0, ...replacement);
  }
  const newMd = out.join("\n");
  if (write && newMd !== md) writeFileSync(path, newMd);

  // BigQuery syntax check
  const bq = blocks.filter((b) => b.lang === "bigquery").map((b) => ({ line: b.start + 1, section: b.section, code: b.code }));
  if (bq.length) {
    const report = execFileSync("python3", ["-I", join(HERE, "check_bigquery.py")], { input: JSON.stringify(bq) }).toString().trim();
    if (report) problems.push(report);
  }

  console.log(`\n== ${path}: ${sqlBlocks.length} sql blocks run, ${bq.length} bigquery blocks checked, ${problems.length} problems`);
  for (const p of problems) console.log("  " + p);
  return problems.length;
}

const args = process.argv.slice(2);
const write = !args.includes("--check");
let total = 0;
for (const f of args.filter((a) => !a.startsWith("--"))) total += await processFile(f, write);
process.exit(total ? 1 : 0);
