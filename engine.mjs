// Shared SQL engine: statement splitting, psql-style rendering, running statements on PGlite.
// Used by the browser worker (worker.js) and by tools/run_chapter.mjs, so the app shows
// exactly the kind of output printed in the chapters.

const NUMERIC_OIDS = new Set([20, 21, 23, 26, 700, 701, 790, 1700]);
const TAGGED = /^(INSERT|UPDATE|DELETE|MERGE|COPY|COMMIT|ROLLBACK|CALL)\b/;

// ---------- statement splitter (quotes, E'' strings, dollar quotes, comments) ----------
export function splitStatements(sql) {
  const out = [];
  let start = 0, i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === "-" && d === "-") { const j = sql.indexOf("\n", i); i = j < 0 ? n : j + 1; continue; }
    if (c === "/" && d === "*") {
      let depth = 1; i += 2;
      while (i < n && depth) { if (sql.startsWith("/*", i)) { depth++; i += 2; } else if (sql.startsWith("*/", i)) { depth--; i += 2; } else i++; }
      continue;
    }
    if (c === "'") {
      const escaped = /[eE]/.test(sql[i - 1] || "") && !/[\w]/.test(sql[i - 2] || "");
      i++;
      while (i < n) {
        if (escaped && sql[i] === "\\") { i += 2; continue; }
        if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } i++; break; }
        i++;
      }
      continue;
    }
    if (c === '"') { i++; while (i < n && !(sql[i] === '"' && sql[i + 1] !== '"')) i += sql[i] === '"' ? 2 : 1; i++; continue; }
    if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z_0-9]*)?\$/.exec(sql.slice(i));
      if (m && !/[\w]/.test(sql[i - 1] || "")) {
        const tag = m[0]; const j = sql.indexOf(tag, i + tag.length);
        i = j < 0 ? n : j + tag.length; continue;
      }
    }
    if (c === ";") { out.push(sql.slice(start, i + 1)); start = i + 1; }
    i++;
  }
  out.push(sql.slice(start));
  const meaningful = (s) => s.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim().length > 0;
  return out.map((s) => s.trim()).filter(meaningful);
}

// ---------- psql-like rendering ----------
const width = (s) => [...s].length;
export function renderTable(fields, rows) {
  const names = fields.map((f) => f.name);
  const right = fields.map((f) => NUMERIC_OIDS.has(f.dataTypeID));
  const cells = rows.map((r) => r.map((v) => (v === null ? "NULL" : String(v)).split("\n")));
  const w = names.map((h, k) => Math.max(width(h), ...cells.map((r) => Math.max(...r[k].map(width)))));
  const pad = (s, k, align) => {
    const gap = w[k] - width(s);
    if (align === "c") { const l = Math.floor(gap / 2); return " ".repeat(l) + s + " ".repeat(gap - l); }
    return align === "r" ? " ".repeat(gap) + s : s + " ".repeat(gap);
  };
  const lines = [];
  lines.push(" " + names.map((h, k) => pad(h, k, "c")).join(" | "));
  lines.push(w.map((x) => "-".repeat(x + 2)).join("+"));
  for (const r of cells) {
    const h = Math.max(...r.map((c) => c.length));
    for (let line = 0; line < h; line++)
      lines.push(" " + r.map((c, k) => pad(c[line] ?? "", k, right[k] ? "r" : "l")).join(" | "));
  }
  lines.push(rows.length === 1 ? "(1 row)" : `(${rows.length} rows)`);
  return lines.map((l) => l.replace(/\s+$/, "")).join("\n");
}

export function formatError(e, kind = "ERROR") {
  const sev = e.severity && e.severity !== "ERROR" ? e.severity : kind;
  let s = `${sev}:  ${e.message}`;
  if (e.detail) s += `\nDETAIL:  ${e.detail}`;
  if (e.hint) s += `\nHINT:  ${e.hint}`;
  return s;
}

function queryMessage(sql) {
  const body = new TextEncoder().encode(sql + "\0");
  const msg = new Uint8Array(5 + body.length);
  msg[0] = 0x51; // 'Q' (simple query protocol)
  new DataView(msg.buffer).setInt32(1, 4 + body.length);
  msg.set(body, 5);
  return msg;
}

// Run one statement; returns { text, failed, tag }: psql-like text (tables, DML command tags, NOTICE/ERROR lines),
// whether it failed, and the server's command tag (e.g. "CREATE TABLE"), which the text omits for DDL.
export async function runStatement(db, stmt) {
  const parts = [];
  let fields = null, rows = [], failed = false, tag = "";
  const notices = [];
  let msgs;
  try {
    msgs = await db.execProtocolStream(queryMessage(stmt), { throwOnError: false, onNotice: (m) => notices.push(m) });
  } catch (e) {
    return { text: formatError(e), failed: true };
  }
  for (const m of msgs) {
    if (m.name === "notice") { parts.push(formatError(m, "NOTICE")); continue; }
    if (m.name === "rowDescription") { fields = m.fields; rows = []; }
    else if (m.name === "dataRow") rows.push(m.fields);
    else if (m.name === "commandComplete") {
      tag = m.text;
      if (fields) parts.push(renderTable(fields, rows));
      if (TAGGED.test(m.text)) parts.push(m.text);
      fields = null;
    } else if (m.name === "error") { parts.push(formatError(m)); failed = true; }
  }
  for (const m of notices) if (!msgs.includes(m)) parts.unshift(formatError(m, "NOTICE"));
  return { text: parts.join("\n\n"), failed, tag };
}

// Run a script statement by statement. onResult(i, n, result) is called after each statement.
export async function runScript(db, sql, onResult) {
  const stmts = splitStatements(sql);
  const outs = [];
  let failed = false;
  for (let i = 0; i < stmts.length; i++) {
    const r = await runStatement(db, stmts[i]);
    if (r.text) outs.push(r.text);
    failed ||= r.failed;
    if (onResult) await onResult(i, stmts.length, r);
  }
  return { text: outs.join("\n\n"), failed, statements: stmts.length };
}

// Extensions named in CREATE EXTENSION statements of a script (lower-case, unquoted).
export function extensionsIn(sql) {
  const names = new Set();
  const re = /create\s+extension\s+(?:if\s+not\s+exists\s+)?"?([a-z_][a-z0-9_]*)"?/gi;
  for (const stmt of splitStatements(sql)) {
    const code = stmt.replace(/--[^\n]*/g, "");
    let m; while ((m = re.exec(code))) names.add(m[1].toLowerCase());
  }
  return [...names];
}
