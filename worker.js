// Web Worker: PostgreSQL 19 (PGlite, WebAssembly) running the sample database.
// The page terminates this worker to stop a runaway query, then starts a new one.
//
// Messages in:  {t:"init", seed, exts}      (re)create the database: seed it, load the listed extensions
//               {t:"reset"}                  fresh copy of the seeded database (same extensions)
//               {t:"run", sql}               run a script statement by statement
//               {t:"replay", blocks}         reset, then run [{code, error}] quietly; report a summary
// Messages out: {t:"status", s} {t:"ready", version, exts} {t:"res", text, failed, tag}
//               {t:"done", failed, statements} {t:"replayed", blocks, statements, unexpected, expected} {t:"fatal", s}

import { PGlite } from "https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.1/dist/index.js";
import { runScript, runStatement, splitStatements } from "./engine.mjs";

const CDN = "https://cdn.jsdelivr.net/npm/@electric-sql/";
// Extensions bundled with PGlite 0.6.1 (each is downloaded only when listed in exts).
const CONTRIB = ["amcheck", "auto_explain", "bloom", "btree_gin", "btree_gist", "citext", "cube", "dict_int",
  "dict_xsyn", "earthdistance", "file_fdw", "fuzzystrmatch", "hstore", "intarray", "isn", "lo", "ltree",
  "moddatetime", "pageinspect", "pg_buffercache", "pg_freespacemap", "pg_surgery", "pg_trgm", "pg_visibility",
  "pg_stat_statements", "pg_walinspect", "pgcrypto", "seg", "tablefunc", "tcn", "tsm_system_rows", "tsm_system_time", "unaccent", "uuid_ossp"];
const EXTRA = { postgis: CDN + "pglite-postgis@0.3.1/dist/index.js", pgtap: CDN + "pglite-pgtap@0.1.1/dist/index.js" };

let db = null, seed = "", exts = [], template = null, version = "";
const say = (s) => postMessage({ t: "status", s });

async function loadExtensions(names) {
  const out = {};
  for (const name of names) {
    const url = EXTRA[name] || (CONTRIB.includes(name) ? `${CDN}pglite@0.6.1/dist/contrib/${name}.js` : null);
    if (!url) continue;
    const mod = await import(url);
    out[name] = mod[name];
  }
  return out;
}

async function create() {
  if (db) { try { await db.close(); } catch {} db = null; }
  const extensions = await loadExtensions(exts);
  if (!template) {
    say("Starting PostgreSQL…");
    const first = await PGlite.create({ extensions });
    await first.exec(seed);
    template = await first.dumpDataDir("none");
    await first.close();
  }
  db = await PGlite.create({ extensions, loadDataDir: template });
  await db.exec("SET TimeZone = 'UTC'");
  if (!version) version = (await db.query("SHOW server_version")).rows[0].server_version;
}

async function handle(m) {
  if (m.t === "init") {
    if (m.seed) { seed = m.seed; template = null; }
    exts = [...new Set(m.exts || [])].filter((n) => EXTRA[n] || CONTRIB.includes(n));
    const heavy = exts.filter((n) => EXTRA[n]);
    if (heavy.length) say(`Loading ${heavy.join(", ")}…` + (exts.includes("postgis") ? " (PostGIS is about 20 MB)" : ""));
    await create();
    postMessage({ t: "ready", version, exts });
  } else if (m.t === "reset") {
    await create();
    postMessage({ t: "ready", version, exts });
  } else if (m.t === "run") {
    const r = await runScript(db, m.sql, (i, n, res) => postMessage({ t: "res", ...res }));
    postMessage({ t: "done", failed: r.failed, statements: r.statements });
  } else if (m.t === "replay") {
    await create();
    let statements = 0, unexpected = 0, expected = 0, firstProblem = "";
    for (const b of m.blocks) {
      let failed = false, err = "";
      for (const stmt of splitStatements(b.code)) {
        const r = await runStatement(db, stmt);
        statements++;
        if (r.failed) { failed = true; err ||= r.text.split("\n").find((l) => l.startsWith("ERROR")) || ""; }
      }
      if (failed && b.error) expected++;
      else if (failed) { unexpected++; firstProblem ||= err; }
    }
    postMessage({ t: "replayed", blocks: m.blocks.length, statements, unexpected, expected, firstProblem });
  }
}

let queue = Promise.resolve();
onmessage = (e) => {
  queue = queue.then(() => handle(e.data)).catch((err) => postMessage({ t: "fatal", s: String(err && err.message || err) }));
};
