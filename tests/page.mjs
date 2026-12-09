// Static & pure-function checks for Polysome AUC Viewer (zero dependencies).
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const ver = html.match(/const VERSION = "([^"]+)";/)?.[1];
const algoVer = html.match(/const ALGO_VERSION = "([^"]+)";/)?.[1];
const topCl = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8").match(/^## ([^\s—]+)/m)?.[1];
assert.ok(ver && ver === topCl, `VERSION (${ver}) must match top CHANGELOG entry (${topCl})`);
assert.equal(algoVer, "1.3", "ALGO_VERSION must stay 1.3 to preserve settingsHash()");

// 1. Metadata & script compilation
assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
assert.match(html, /<meta property="og:url" content="https:\/\/polysome\.centaeva\.com\/">/);
assert.match(html, /<meta property="og:image" content="https:\/\/centaeva\.com\/og\/polysome\.jpg">/);
assert.match(html, /href="https:\/\/atlas\.centaeva\.com\/\?f=sumo&amp;v=papers"[^>]*rel="noopener"/);
assert.match(html, /href="https:\/\/sumo\.centaeva\.com"[^>]*rel="noopener"/);

let mainScript = "";
let scriptCount = 0;
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  const attrs = m[1];
  if (/\bsrc\s*=/.test(attrs)) continue;
  const tm = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const t = (tm && (tm[1] ?? tm[2] ?? tm[3]) || "").toLowerCase();
  if (t && t !== "text/javascript" && t !== "application/javascript" && t !== "module") continue;
  new Function(m[2]);
  scriptCount++;
  if (m[2].includes("function aucRegion")) mainScript = m[2];
}
assert.ok(scriptCount >= 2 && mainScript, "expected head and main scripts");
assert.match(mainScript, /function settingsObj\(\)\s*\{\s*[\s\S]*?\bversion:\s*ALGO_VERSION\b/);
assert.doesNotMatch(mainScript, /Math\.random\(\)\s*-\s*0\.5/);

// 2. Extract and exercise pure escaping, markdown link guard, XY parser, session decompression limit, and trapezoidal AUC
function extractFn(name) {
  const start = mainScript.search(new RegExp(`(?:async\\s+)?function ${name}\\s*\\(`));
  assert.ok(start >= 0, `missing function ${name}`);
  let depth = 0, i = mainScript.indexOf("{", start);
  for (; i < mainScript.length; i++) {
    if (mainScript[i] === "{") depth++;
    else if (mainScript[i] === "}" && --depth === 0) return mainScript.slice(start, i + 1);
  }
  assert.fail(`unterminated function ${name}`);
}
const ctx = vm.createContext({
  MAX_SESSION_CHARS: 256 * 1024,
  MAX_SESSION_BYTES: 2 * 1024 * 1024,
  Blob,
  Response,
  TextEncoder,
  TextDecoder,
  CompressionStream,
  DecompressionStream,
  btoa: s => Buffer.from(s, "binary").toString("base64"),
  atob: s => Buffer.from(s, "base64").toString("binary"),
  bounds: { m1: 1, m2: 2, p3: 4 },
  px_: (t, i) => t.x[i],
  Y_: t => t.y,
  interp: (t, x) => {
    for (let i = 1; i < t.x.length; i++) {
      if (x <= t.x[i]) return t.y[i - 1] + (x - t.x[i - 1]) / (t.x[i] - t.x[i - 1]) * (t.y[i] - t.y[i - 1]);
    }
    return t.y[t.y.length - 1];
  },
});
vm.runInContext([
  `const b64u = ${mainScript.match(/const b64u = [^\n]+/)[0].replace(/^const b64u = /, "")}`,
  `const unb64u = ${mainScript.match(/const unb64u = [^\n]+/)[0].replace(/^const unb64u = /, "")}`,
  extractFn("esc"),
  extractFn("mdToHtml"),
  extractFn("parseXY"),
  extractFn("aucRegion"),
  extractFn("madeUpProfile"),
  extractFn("encodeSession"),
  extractFn("decodeSession"),
].join("\n"), ctx);

assert.equal(ctx.esc(`a&<b>"c"'d'`), "a&amp;&lt;b&gt;&quot;c&quot;&#39;d&#39;");
assert.equal(ctx.esc(null), "");
assert.equal(ctx.esc(42), "42");

const mdOut = ctx.mdToHtml("[ok](https://example.com) [x](javascript:alert(1))");
assert.match(mdOut, /href="https:\/\/example\.com"/);
assert.doesNotMatch(mdOut, /javascript:/i);

const rows = Array.from({ length: 21 }, (_, i) => `${(i * 0.5).toFixed(1)}\t${(i * 0.5).toFixed(2)}`).join("\n");
const parsed = ctx.parseXY(rows, "sample.txt");
assert.equal(parsed.traces[0].name, "sample");
assert.equal(parsed.traces[0].x.length, 21);
// Integral of y = x on [1, 4] is (16 - 1)/2 = 7.5
const area = ctx.aucRegion(parsed.traces[0], 1, 4, () => 0);
assert.ok(Math.abs(area - 7.5) < 1e-9, `expected 7.5, got ${area}`);

const ex1 = ctx.parseXY(ctx.madeUpProfile(0, 1), "Control_example.txt");
const ex2 = ctx.parseXY(ctx.madeUpProfile(0.85, 2), "Stress_example.txt");
assert.equal(ex1.traces[0].name, "Control_example");
assert.equal(ex2.traces[0].name, "Stress_example");
assert.ok(ex1.traces[0].x.length > 1000 && ex2.traces[0].x.length > 1000);

const encoded = await ctx.encodeSession({ version: "1.3.1", ok: true });
assert.deepEqual(JSON.parse(JSON.stringify(await ctx.decodeSession(encoded))), { version: "1.3.1", ok: true });
const huge = await ctx.encodeSession({ pad: "A".repeat(2.2 * 1024 * 1024) });
await assert.rejects(() => ctx.decodeSession(huge), /exceeds size limit/);

console.log(`page OK: v${ver}, ${scriptCount} scripts compiled, esc/markdown/parseXY/aucRegion/decodeSession/madeUpProfile verified`);
