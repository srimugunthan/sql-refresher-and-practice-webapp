// Ad-hoc probe: node probe.mjs "sql1" "sql2" ... (each run on a fresh seeded db, errors printed)
import { PGlite } from "@electric-sql/pglite";
import * as contrib from "./pglite_extensions.mjs";
import { readFileSync } from "node:fs";
const db = await PGlite.create({ extensions: contrib.all });
await db.exec(readFileSync(new URL("../seed/seed_postgres.sql", import.meta.url), "utf8"));
for (const q of process.argv.slice(2)) {
  try { const r = await db.exec(q); const last = r[r.length - 1]; console.log("OK ", q.slice(0, 80), "=>", JSON.stringify(last?.rows ?? []).slice(0, 300)); }
  catch (e) { console.log("ERR", q.slice(0, 80), "=>", e.message); }
}
