// SQL Practice Reader: one step of the notes on the left, a SQL editor running PostgreSQL 19 (PGlite) on the right.
import { extensionsIn } from "./engine.mjs";

const $ = (id) => document.getElementById(id);
const RUN_TIMEOUT_MS = 30000, REPLAY_TIMEOUT_MS = 180000, LOAD_TIMEOUT_MS = 180000;
// Small extensions loaded with every database. Heavy ones (PostGIS, pgTAP) load when a chapter or your code needs them.
const BASE_EXTS = ["btree_gist", "citext", "pg_trgm", "pgcrypto", "tablefunc"];

// ---- safe storage (keys prefixed: this app may share an origin with the Python reader) ----
const P = "sqlpr:";
const store = {
  get(k) { try { return localStorage.getItem(P + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(P + k, v); } catch {} },
  del(k) { try { localStorage.removeItem(P + k); } catch {} },
};

// ---- data ---------------------------------------------------------------
const chapters = window.CONTENT;
const flat = [];
chapters.forEach((c) => c.steps.forEach((s) => flat.push({ ...s, ch: c })));
const idx = Object.fromEntries(flat.map((s, i) => [s.id, i]));
let cur = idx[store.get("lastStep")] ?? 0;
const isDone = (id) => store.get("done:" + id) === "1";

// ---- editor -------------------------------------------------------------
const cm = CodeMirror($("cmWrap"), {
  mode: "text/x-pgsql", lineNumbers: true, indentUnit: 2, tabSize: 2, indentWithTabs: false,
  autoCloseBrackets: true, matchBrackets: true, lineWrapping: false,
  extraKeys: {
    "Ctrl-Enter": () => run(), "Cmd-Enter": () => run(),
    Tab: (c) => c.somethingSelected() ? c.indentSelection("add") : c.replaceSelection("  ", "end"),
  },
});
let saveTimer;
cm.on("change", () => {
  clearTimeout(saveTimer);
  const id = flat[cur].id, v = cm.getValue();
  saveTimer = setTimeout(() => v ? store.set("buffer:" + id, v) : store.del("buffer:" + id), 250);
});
cm.on("cursorActivity", () => {
  $("runBtn").firstChild.textContent = cm.somethingSelected() ? "▶ Run selection " : "▶ Run ";
});
function flushSave() {
  clearTimeout(saveTimer);
  const id = flat[cur].id, v = cm.getValue();
  v ? store.set("buffer:" + id, v) : store.del("buffer:" + id);
}

// ---- rendering ----------------------------------------------------------
marked.setOptions({ gfm: true, breaks: false, headerIds: false, mangle: false });
const KINDS = {
  sql: ["sql", "PostgreSQL"],
  error: ["error", "PostgreSQL · raises an error"],
  norun: ["norun", "PostgreSQL · not run in the notes"],
  bigquery: ["bigquery", "BigQuery · read only (cannot run here)"],
  output: ["output", "Output"],
};
function kindOf(lang) {
  const w = (lang || "").trim().split(/\s+/);
  if (w[0] === "sql") return w.includes("error") ? "error" : w.includes("norun") ? "norun" : "sql";
  if (w[0] === "bigquery") return "bigquery";
  return w[0] ? null : "plain";
}
// Markdown → HTML. A bare ``` block directly after a PostgreSQL block is that block's output.
function renderMd(md) {
  const tokens = marked.lexer(md);
  let prev = null;
  for (const t of tokens) {
    if (t.type === "space") continue;
    if (t.type === "code") {
      let k = kindOf(t.lang);
      if (k === "plain" && prev && ["sql", "error", "norun"].includes(prev)) k = "output";
      t.lang = "x-kind-" + (k || "other") + (t.lang ? " " + t.lang : "");
      prev = k;
    } else prev = null;
  }
  return marked.parser(tokens);
}

function render() {
  const s = flat[cur];
  $("crumb").innerHTML = `Ch ${s.ch.num} · ${esc(s.ch.title)} <span>›</span> ${fmt(s.title)}`;
  renderProgress();
  $("doneChk").checked = isDone(s.id);
  $("prevBtn").disabled = cur === 0;
  $("nextBtn").disabled = cur === flat.length - 1;

  const firstOfChapter = s.ch.steps[0].id === s.id;
  $("intro").hidden = !(firstOfChapter && s.ch.intro);
  $("intro").innerHTML = firstOfChapter && s.ch.intro ? marked.parse(s.ch.intro) : "";

  const md = $("md");
  md.innerHTML = renderMd(s.md);
  md.querySelectorAll("pre").forEach((pre) => {
    const code = pre.querySelector("code");
    if (!code) return;
    const m = /language-x-kind-(\w+)/.exec(code.className);
    const kind = m ? m[1] : "other";
    if (KINDS[kind]) { pre.dataset.kind = kind; pre.dataset.label = KINDS[kind][1]; }
    if (["sql", "error", "norun", "bigquery"].includes(kind)) {
      code.className = "language-sql";
      hljs.highlightElement(code);
    }
    if (["sql", "error", "norun"].includes(kind)) {
      const b = document.createElement("button");
      b.className = "cp"; b.textContent = "Copy to editor";
      b.onclick = () => copyToEditor(code.textContent);
      pre.appendChild(b);
    }
  });

  const bar = $("stepBar");
  const stepNo = s.ch.steps.findIndex((x) => x.id === s.id);
  const canReplay = stepNo > 0 && s.ch.steps.slice(0, stepNo).some((x) => x.sql.length);
  bar.innerHTML = (s.badge ? `<span class="badge">${esc(s.badge)}</span>` : "") +
    (s.ch.sequential && canReplay ? `<span class="seq" title="Examples here use objects created in earlier steps">Builds on earlier steps</span>` : "") +
    `<span class="sp"></span>` +
    (canReplay ? `<button id="replayBtn" class="${s.ch.sequential ? "hot" : ""}" title="Reset the database, then run every example of the chapter's earlier steps">Replay earlier steps</button>` : "") +
    `<button id="copyAll" title="Append every PostgreSQL block of this step to the editor">Copy all code</button>`;
  $("copyAll").onclick = () => {
    const blocks = [...md.querySelectorAll("pre")].filter((p) => ["sql", "error", "norun"].includes(p.dataset.kind));
    if (blocks.length) copyToEditor(blocks.map((p) => p.querySelector("code").textContent.replace(/\n$/, "")).join("\n\n") + "\n");
  };
  if (canReplay) $("replayBtn").onclick = () => replay(stepNo);
  $("notes").scrollTop = 0;

  cm.setValue(store.get("buffer:" + s.id) || "");
  cm.clearHistory();
  store.set("lastStep", s.id);
  highlightToc();
}
function renderProgress() {
  const doneCount = flat.filter((x) => isDone(x.id)).length;
  $("progText").textContent = `${cur + 1}/${flat.length} · ${doneCount} done`;
  $("progFill").style.width = (100 * doneCount / flat.length) + "%";
}
function esc(t) { return t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
// Titles keep markdown inline code: show `x` as <code>x</code>.
function fmt(t) { return esc(t).replace(/`([^`]+)`/g, "<code>$1</code>"); }
function copyToEditor(text) {
  const v = cm.getValue();
  cm.setValue(v.trim() ? v.replace(/\s*$/, "\n\n") + text : text);
  setTab("editor"); cm.focus(); cm.setCursor(cm.lineCount(), 0);
}
function go(i) {
  if (i < 0 || i >= flat.length) return;
  flushSave(); cur = i; render();
}

// ---- navigation ---------------------------------------------------------
$("prevBtn").onclick = () => go(cur - 1);
$("nextBtn").onclick = () => go(cur + 1);
$("doneChk").onchange = (e) => {
  e.target.checked ? store.set("done:" + flat[cur].id, "1") : store.del("done:" + flat[cur].id);
  renderProgress(); highlightToc();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("toc").hidden) return closeToc();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openToc(); }
  else if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); go(cur - 1); }
  else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); go(cur + 1); }
});

// ---- TOC ----------------------------------------------------------------
const openCh = new Set();
function buildToc(filter = "") {
  const q = filter.trim().toLowerCase();
  const tree = $("tocTree");
  tree.innerHTML = "";
  chapters.forEach((c) => {
    const steps = c.steps.filter((s) => !q || s.title.toLowerCase().includes(q) || c.title.toLowerCase().includes(q));
    if (!steps.length) return;
    const open = q || openCh.has(c.num) || flat[cur].ch === c;
    const doneN = c.steps.filter((s) => isDone(s.id)).length;
    const h = document.createElement("div");
    h.className = "ch";
    h.innerHTML = `<span class="n">${open ? "▾" : "▸"}</span><span>${c.num} ${esc(c.title)}</span><span class="n" style="margin-left:auto">${doneN}/${c.steps.length}</span>`;
    h.onclick = () => { open && !q ? openCh.delete(c.num) : openCh.add(c.num); buildToc(filter); };
    tree.appendChild(h);
    if (open) {
      const box = document.createElement("div"); box.className = "steps";
      steps.forEach((s) => {
        const d = document.createElement("div");
        d.className = "st" + (flat[cur].id === s.id ? " cur" : "");
        d.innerHTML = `<span class="ck">${isDone(s.id) ? "✓" : ""}</span><span class="t">${fmt(s.title)}</span>`;
        d.onclick = () => { go(idx[s.id]); closeToc(); };
        box.appendChild(d);
      });
      tree.appendChild(box);
    }
  });
}
function highlightToc() { if (!$("toc").hidden) buildToc($("tocSearch").value); }
function openToc() {
  $("toc").hidden = $("scrim").hidden = false;
  $("tocSearch").value = ""; buildToc();
  const c = $("tocTree").querySelector(".cur"); if (c) c.scrollIntoView({ block: "center" });
  $("tocSearch").focus();
}
function closeToc() { $("toc").hidden = $("scrim").hidden = true; }
$("tocBtn").onclick = openToc;
$("scrim").onclick = closeToc;
$("tocSearch").oninput = (e) => buildToc(e.target.value);

// ---- theme, tabs, split -------------------------------------------------
function applyTheme(t) { if (t) document.documentElement.dataset.theme = t; }
applyTheme(store.get("theme"));
$("themeBtn").onclick = () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
  const t = dark ? "light" : "dark"; applyTheme(t); store.set("theme", t);
};
function setTab(t) {
  $("main").dataset.tab = t;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  cm.refresh();
}
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
(() => {
  const saved = parseFloat(store.get("splitPct"));
  if (saved) $("notes").style.flexBasis = saved + "%";
  let drag = false;
  $("split").onmousedown = (e) => { drag = true; e.preventDefault(); };
  addEventListener("mouseup", () => { if (drag) { drag = false; cm.refresh(); } });
  addEventListener("mousemove", (e) => {
    if (!drag) return;
    const r = $("main").getBoundingClientRect();
    const pct = Math.min(80, Math.max(20, 100 * (e.clientX - r.left) / r.width));
    $("notes").style.flexBasis = pct + "%"; store.set("splitPct", pct.toFixed(1));
  });
})();

// ---- database worker ----------------------------------------------------
// One database per chapter: the first run in a chapter starts from a fresh copy of the sample data,
// and later runs in the same chapter keep building on it (like one psql session).
let worker = null, pgVersion = "", loaded = [], dbChapter = null, busy = false, timer = null, t0 = 0;
let pending = null; // resolve function for the current request
function send(msg, timeoutMs) {
  return new Promise((resolve) => {
    pending = resolve;
    clearTimeout(timer);
    timer = setTimeout(() => stop(true, timeoutMs), timeoutMs);
    worker.postMessage(msg);
  });
}
function settle(v) { clearTimeout(timer); const p = pending; pending = null; if (p) p(v); }

function startWorker() {
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onerror = (e) => {
    setStatus("Database worker failed to load");
    append(location.protocol === "file:"
      ? "Browsers block the database worker for pages opened from disk (file://).\nServe the folder instead:\n  cd <this folder> && python3 -m http.server 8000\nthen open http://localhost:8000/\n"
      : "Could not start PGlite: " + (e.message || "check network access to cdn.jsdelivr.net") + "\n", "e");
    settle({ t: "fatal" });
  };
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.t === "status") setStatus(m.s);
    else if (m.t === "ready") { pgVersion = m.version; loaded = m.exts; setStatus(`PostgreSQL ${pgVersion} ready`); settle(m); }
    else if (m.t === "res") showResult(m);
    else if (m.t === "done" || m.t === "replayed") settle(m);
    else if (m.t === "fatal") { append("Internal error: " + m.s + "\n", "e"); settle(m); }
  };
}
// Make sure the database exists, belongs to the current chapter, and has the extensions the code needs.
async function ensureDb(code = "") {
  const ch = flat[cur].ch;
  const want = [...new Set([...BASE_EXTS, ...loaded, ...ch.exts, ...extensionsIn(code)])].sort();
  const missing = want.filter((x) => !loaded.includes(x));
  if (!worker) startWorker();
  if (dbChapter === null || missing.length) {
    if (dbChapter !== null && missing.length) append(`Loading extension ${missing.join(", ")}: the database restarts with a fresh copy of the sample data.\n`, "w");
    const r = await send({ t: "init", seed: window.SEED, exts: want }, LOAD_TIMEOUT_MS);
    if (r.t !== "ready") return false;
    dbChapter = ch.num;
  } else if (dbChapter !== ch.num) {
    append(`Fresh sample database for chapter ${ch.num}.\n`, "m");
    const r = await send({ t: "reset" }, LOAD_TIMEOUT_MS);
    if (r.t !== "ready") return false;
    dbChapter = ch.num;
  }
  return true;
}

function setStatus(s) { $("status").textContent = s; }
function clearOut() { $("out").textContent = ""; }
function append(s, cls) {
  const sp = document.createElement("span");
  if (cls) sp.className = cls;
  sp.textContent = s; $("out").appendChild(sp); $("out").scrollTop = 1e9;
}
let resultsShown = 0;
function showResult(r) {
  if (resultsShown++) append("\n");
  if (!r.text) { append((r.tag || "OK") + "\n", "m"); return; }
  for (const line of r.text.split("\n")) {
    const cls = /^(ERROR|DETAIL|HINT|CONTEXT):/.test(line) ? "e" : /^(NOTICE|WARNING|INFO):/.test(line) ? "w" : "";
    append(line + "\n", cls);
  }
}
function setBusy(b) {
  busy = b;
  $("runBtn").disabled = b; $("stopBtn").disabled = !b; $("resetDbBtn").disabled = b;
  const rb = $("replayBtn"); if (rb) rb.disabled = b;
}

async function run() {
  if (busy) return;
  const code = cm.somethingSelected() ? cm.getSelection() : cm.getValue();
  if (!code.trim()) { clearOut(); append("(editor is empty: write a query, or use “Copy to editor” on an example)\n", "m"); return; }
  flushSave(); clearOut(); setBusy(true); resultsShown = 0;
  setStatus(dbChapter === null ? "Starting PostgreSQL… (first load is about 15 MB)" : "Running…");
  if (!(await ensureDb(code))) return setBusy(false);
  setStatus("Running…"); t0 = performance.now();
  const r = await send({ t: "run", sql: code }, RUN_TIMEOUT_MS);
  if (r.t === "done") {
    if (!r.statements) append("(nothing to run: the text is only comments)\n", "m");
    setStatus(`${r.failed ? "Finished with errors" : "Finished"} in ${((performance.now() - t0) / 1000).toFixed(2)} s · ${r.statements} statement${r.statements === 1 ? "" : "s"} · PostgreSQL ${pgVersion}`);
  }
  setBusy(false);
}

async function replay(stepNo) {
  if (busy) return;
  const ch = flat[cur].ch;
  const blocks = ch.steps.slice(0, stepNo).flatMap((s) => s.sql);
  clearOut(); setBusy(true);
  setStatus(`Replaying ${blocks.length} examples…`);
  if (!(await ensureDb(blocks.map((b) => b.code).join("\n")))) return setBusy(false);
  t0 = performance.now();
  const r = await send({ t: "replay", blocks }, REPLAY_TIMEOUT_MS);
  if (r.t === "replayed") {
    dbChapter = ch.num;
    append(`Database reset, then replayed ${r.blocks} examples (${r.statements} statements) from steps 1–${stepNo} of chapter ${ch.num}.\n`, "m");
    if (r.expected) append(`${r.expected} of them raised the errors the notes expect.\n`, "m");
    if (r.unexpected) append(`${r.unexpected} raised an unexpected error. First: ${r.firstProblem}\n`, "e");
    append("The database is now in the state this step expects.\n", "m");
    setStatus(`Replayed in ${((performance.now() - t0) / 1000).toFixed(1)} s · PostgreSQL ${pgVersion}`);
  }
  setBusy(false);
}

async function resetDb() {
  if (busy) return;
  clearOut(); setBusy(true);
  if (dbChapter === null) { await ensureDb(); }
  else {
    setStatus("Resetting…");
    const r = await send({ t: "reset" }, LOAD_TIMEOUT_MS);
    if (r.t === "ready") dbChapter = flat[cur].ch.num;
  }
  append("The sample database is back to its original state.\n", "m");
  setBusy(false);
}

function stop(timedOut, ms) {
  if (!busy && !pending) return;
  worker.terminate(); worker = null; dbChapter = null;
  append(timedOut ? `\n[timed out after ${ms / 1000} s: stopped. The database was restarted, so earlier changes are gone.]\n`
                  : "\n[stopped. The database was restarted, so earlier changes are gone.]\n", "e");
  setStatus("Stopped");
  settle({ t: "stopped" });
  setBusy(false);
}

$("runBtn").onclick = run;
$("stopBtn").onclick = () => stop(false);
$("resetBtn").onclick = () => { cm.setValue(""); clearOut(); store.del("buffer:" + flat[cur].id); cm.focus(); };
$("resetDbBtn").onclick = resetDb;

// ---- boot ---------------------------------------------------------------
render();
// Warm up: load PostgreSQL in the background so the first Run is quick.
(async () => { setBusy(true); setStatus("Starting PostgreSQL… (first load is about 15 MB)"); await ensureDb(); setBusy(false); })();
