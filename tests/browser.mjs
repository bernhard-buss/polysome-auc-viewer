// Real-browser verification (Playwright + installed Chrome) under the
// production Cloudflare hash-CSP headers on desktop and 390px phone viewports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright-core");
} catch {
  playwright = require(resolve(root, "../../centaeva/node_modules/playwright-core"));
}
const { chromium } = playwright;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
};

function buildCsp(html) {
  const hashes = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/.test(attrs)) continue;
    const tm = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const t = ((tm && (tm[1] ?? tm[2] ?? tm[3])) || "").toLowerCase();
    if (t && t !== "text/javascript" && t !== "application/javascript" && t !== "module") continue;
    hashes.push("'sha256-" + createHash("sha256").update(m[2], "utf8").digest("base64") + "'");
  }
  return [
    "default-src 'none'",
    `script-src 'self' ${hashes.join(" ")} https://centaeva.com`,
    "style-src 'self' 'unsafe-inline' https://centaeva.com",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://centaeva.com",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const html = readFileSync(join(root, "index.html"), "utf8");
const csp = buildCsp(html);
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const rel = normalize(decodeURIComponent(path)).replace(/^\/+/, "") || "index.html";
  const file = resolve(root, rel);
  if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404).end(); return; }
  const hdrs = { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "X-Robots-Tag": "noindex, nofollow" };
  if (rel === "index.html") hdrs["Content-Security-Policy"] = csp;
  res.writeHead(200, hdrs);
  res.end(readFileSync(file));
});

await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ channel: "chrome", headless: true });

try {
  // 1. Desktop (1280x900)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light" });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", e => errs.push(e.message));
  page.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", e => window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`));
  });
  await page.route("https://centaeva.com/**", route => route.fulfill({ status: 200, contentType: route.request().url().endsWith(".css") ? "text/css" : "application/javascript", body: "" }));
  await page.goto(base, { waitUntil: "load" });

  // Load 2 example profiles and wait for results + SVG chart
  await page.locator("#exbtn").click();
  await page.waitForFunction(() => document.querySelectorAll("#results tbody tr").length === 2 && !!document.getElementById("chart"));
  await page.waitForFunction(() => /Loaded 2 example profiles/.test(document.getElementById("pav-live")?.textContent || ""));

  // Open gradient profile details so all profile inputs are visible and check every visible input/select has an accessible name
  await page.locator("details.prof summary").click();
  const unlabelled = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("input, select, textarea")) {
      const st = getComputedStyle(el);
      if (el.hidden || st.display === "none" || st.visibility === "hidden" || el.closest("[hidden]") || (el.closest("details") && !el.closest("details").open && !el.closest("summary"))) continue;
      if (el.getClientRects().length === 0) continue;
      const byFor = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const hasName = !!(el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.closest("label") || byFor);
      if (!hasName) out.push(el.outerHTML.slice(0, 120));
    }
    return out;
  });
  assert.deepEqual(unlabelled, [], "Unlabelled visible controls: " + unlabelled.join("\n"));

  // Keyboard sort on Results header
  const th = page.locator("#results thead th[data-s='pm']");
  await th.focus();
  await page.keyboard.press("Enter");
  assert.equal(await th.getAttribute("aria-sort"), "ascending");

  // Theme button keeps aria-label="Dark mode" and flips aria-pressed + title
  const tbtn = page.locator("#themebtn");
  assert.equal(await tbtn.getAttribute("aria-label"), "Dark mode");
  assert.equal(await tbtn.getAttribute("aria-pressed"), "false");
  await tbtn.click();
  assert.equal(await tbtn.getAttribute("aria-label"), "Dark mode");
  assert.equal(await tbtn.getAttribute("aria-pressed"), "true");
  assert.equal(await tbtn.getAttribute("title"), "Switch to light");

  const sumoFieldAtlas = page.locator('footer a[href*="atlas.centaeva.com/?f=sumo"]');
  const sumoViewer = page.locator('footer a[href="https://sumo.centaeva.com"]');
  assert.equal(await sumoFieldAtlas.count(), 1);
  assert.equal(await sumoViewer.count(), 1);
  assert.equal(await sumoFieldAtlas.getAttribute("target"), "_blank");
  assert.equal(await sumoFieldAtlas.getAttribute("rel"), "noopener");
  assert.equal(await sumoViewer.getAttribute("target"), "_blank");
  assert.equal(await sumoViewer.getAttribute("rel"), "noopener");

  // Help dialog opens via #helpbtn, closes via Escape, restores focus
  await page.locator("#helpbtn").click();
  await page.locator("#help[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.getElementById("help").open && document.activeElement?.id === "helpbtn");

  // Gradient preset dialog opens via #pf_save_btn, closes via Escape, restores focus
  await page.locator("#pf_save_btn").click();
  await page.locator("#presetdlg[open]").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.getElementById("presetdlg").open && document.activeElement?.id === "pf_save_btn");

  assert.deepEqual(await page.evaluate(() => window.__cspViolations), []);
  assert.deepEqual(errs, [], "Polysome desktop errors: " + errs.join("; "));
  await ctx.close();

  // 2. Phone (390x844): load example profiles, verify zero horizontal overflow
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light" });
  const mpage = await mctx.newPage();
  const merrs = [];
  mpage.on("pageerror", e => merrs.push(e.message));
  mpage.on("console", m => { if (m.type() === "error") merrs.push(m.text()); });
  await mpage.route("https://centaeva.com/**", route => route.fulfill({ status: 200, contentType: route.request().url().endsWith(".css") ? "text/css" : "application/javascript", body: "" }));
  await mpage.goto(base, { waitUntil: "load" });
  await mpage.locator("#exbtn").click();
  await mpage.waitForFunction(() => document.querySelectorAll("#results tbody tr").length === 2 && !!document.getElementById("chart"));
  assert.deepEqual(await mpage.evaluate(() => [document.documentElement.scrollWidth, innerWidth]), [390, 390]);
  if (process.env.PAV_SHOT) {
    await mpage.screenshot({ path: process.env.PAV_SHOT, fullPage: true });
  }
  assert.deepEqual(merrs, [], "Polysome phone errors: " + merrs.join("; "));
  await mctx.close();

  console.log("browser OK: labels, keyboard sort, dialogs, live announcements, CSP, and 390px layout verified");
} finally {
  await browser.close();
  server.closeAllConnections?.();
  server.close();
}
