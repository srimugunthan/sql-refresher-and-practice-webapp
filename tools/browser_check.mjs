// End-to-end check of the web app in a real browser (Chrome, through playwright-core).
// For every chapter it opens the app on the chapter's first step (fresh database), walks the steps with Next,
// runs each PostgreSQL example in the editor exactly as a learner would, and compares the app's output with
// the output printed in the notes. Writes compat_report.md at the repo root.
//
//   python3 -m http.server 8765 --bind 127.0.0.1     (in the repo root, another terminal)
//   node tools/browser_check.mjs [http://127.0.0.1:8765/] [chapter numbers...]

import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const URL_ = args.find((a) => a.startsWith("http")) || "http://127.0.0.1:8765/";
const only = args.filter((a) => /^\d+$/.test(a)).map(Number);
const content = JSON.parse(readFileSync(join(ROOT, "content.json"), "utf8"));

// Expected output of each runnable block: the bare fenced block right after it in the step's markdown.
function blocksWithOutput(md) {
  const lines = md.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(`{3,})(.*)$/.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && lines[j] !== m[1]) j++;
    const info = m[2].trim().split(/\s+/), code = lines.slice(i + 1, j).join("\n");
    let expected = "";
    if (lines[j + 1] === "```") {
      let k = j + 2; while (k < lines.length && lines[k] !== "```") k++;
      expected = lines.slice(j + 2, k).join("\n");
    }
    if (info[0] === "sql" && !info.includes("norun")) out.push({ code, expected, error: info.includes("error") });
    i = j;
  }
  return out;
}
const norm = (s) => s.replace(/\b\d+(\.\d+)? ms\b/g, "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "uuid")
  .split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e)));

const report = [], summary = { blocks: 0, match: 0, differ: 0 };
const t0 = Date.now();
for (const ch of content) {
  if (only.length && !only.includes(ch.num)) continue;
  // Open the chapter's first step on a fresh page (fresh database).
  await page.goto(URL_);
  await page.evaluate((id) => { localStorage.setItem("sqlpr:lastStep", id); }, ch.steps[0].id);
  await page.reload();
  await page.waitForFunction(() => /ready/.test(document.getElementById("status").textContent), null, { timeout: 180000 });
  let chDiff = 0;
  for (let s = 0; s < ch.steps.length; s++) {
    const step = ch.steps[s];
    if (s > 0) await page.click("#nextBtn");
    for (const b of blocksWithOutput(step.md)) {
      summary.blocks++;
      await page.evaluate((code) => { const cm = document.querySelector(".CodeMirror").CodeMirror; cm.setValue(code); cm.setCursor(0, 0); }, b.code);
      await page.click("#runBtn");
      await page.waitForFunction(() => !document.getElementById("runBtn").disabled && /Finished|Stopped|failed/.test(document.getElementById("status").textContent), null, { timeout: 200000 });
      // The app also prints command tags (muted) for statements the notes show no output for: leave those out.
      const got = await page.evaluate(() => [...document.getElementById("out").childNodes]
        .filter((n) => !(n.classList && n.classList.contains("m"))).map((n) => n.textContent).join(""));
      if (norm(got) === norm(b.expected)) summary.match++;
      else {
        summary.differ++; chDiff++;
        const g = norm(got).split("\n"), e = norm(b.expected).split("\n");
        const k = g.findIndex((l, i) => l !== e[i]);
        report.push(`- **${step.id}** ${step.title}: \`${b.code.split("\n")[0].slice(0, 70)}\`\n  - notes: \`${(e[k] ?? "(end)").slice(0, 110)}\`\n  - app:   \`${(g[k] ?? "(end)").slice(0, 110)}\``);
      }
    }
  }
  console.log(`ch${ch.num} ${ch.title}: ${chDiff ? chDiff + " differences" : "all outputs match"}`);
}
await page.screenshot({ path: join(ROOT, "tools", "screenshot.png") });
await browser.close();

const secs = ((Date.now() - t0) / 1000).toFixed(0);
const lines = ["# Browser compatibility report", "",
  `Every runnable PostgreSQL example was run in the web app (headless Chrome, PGlite from the CDN), chapter by chapter in order, and its output was compared with the output printed in the notes.`, "",
  `Blocks: ${summary.blocks} · match: ${summary.match} · differ: ${summary.differ} · time: ${secs} s` + (only.length ? ` · chapters: ${only.join(", ")}` : ""), ""];
if (consoleErrors.length) lines.push("Page errors:", ...consoleErrors.map((e) => "- " + e), "");
lines.push(...(report.length ? ["Differences:", "", ...report] : ["No differences."]));
writeFileSync(join(ROOT, "compat_report.md"), lines.join("\n") + "\n");
console.log(lines[4]);
process.exit(summary.differ || consoleErrors.length ? 1 : 0);
