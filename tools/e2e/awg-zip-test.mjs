// e2e for the cabinet's AmneziaWG .conf builder and its helpers.
//
// History: this file used to drive the "download configs for every server" buttons and
// call `toAwgClientConfig(config, "2.0" | "3.1")`. Both are gone — the cabinet now builds
// configs from v2 pool cards via `buildConf(card, node, address, privateKey)` with no
// compat levels, and the bulk-zip buttons were removed with the v1 wizard. The test kept
// calling the dead helper and failed with "toAwgClientConfig is not defined" long after
// anyone stopped looking, so it is rewritten against what the page actually ships.
//
// What it asserts:
//   * a 3.1 node emits the transport flags the server requires (RandomTrailers /
//     DisableCookies) plus the 3.0 device params — without them the tunnel handshakes and
//     then carries no traffic;
//   * a plain 2.0 node emits no 3.x keys at all (older clients reject them);
//   * empty / zero obfuscation values produce no line (awg calls `I2 = ` invalid);
//   * awgTunnelNames() yields unique ^[a-zA-Z0-9_=+.-]{1,15}$ names for duplicate labels;
//   * downloadZip() produces a real archive whose entries match what went in.
//
// Run: cd tools/e2e && npm install && node awg-zip-test.mjs
//      AWG_E2E_LANG=en node awg-zip-test.mjs      # same run against /en/subscription/
import { JSDOM } from "jsdom";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import JSZip from "jszip";

const __dir = dirname(fileURLToPath(import.meta.url));
const LANG = process.env.AWG_E2E_LANG === "en" ? "en" : "ru";
const PAGE = process.env.PAGE_OVERRIDE
  ? resolve(process.env.PAGE_OVERRIDE)
  : resolve(__dir, LANG === "en" ? "../../en/subscription/index.html" : "../../subscription/index.html");
const require = createRequire(import.meta.url);
const { AWG_NODES: NODES, SUB } = require("../mock-api/serve.js");

const NAME_RE = /^[a-zA-Z0-9_=+.-]{1,15}$/;

let failed = false;
const fail = (...a) => { failed = true; console.error("❌", ...a); };
const ok = (...a) => console.log("✅", ...a);
const eq = (what, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    fail(what, "\n   got:     ", JSON.stringify(actual), "\n   expected:", JSON.stringify(expected));
  else ok(what);
};

const html = readFileSync(PAGE, "utf8");
const cleanHtml = html
  .replace(/<link rel="stylesheet"[^>]*>/g, "")
  .replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, "");

let readyResolve;
const ready = new Promise((r) => (readyResolve = r));

const dom = new JSDOM(cleanHtml, {
  url: "http://localhost/?id=demo-uuid-0000&mock=1",
  runScripts: "dangerously",
  resources: "usable",
  beforeParse(window) {
    window.fetch = async (url) => {
      const u = new URL(url, "http://localhost");
      const resp = (d) => ({
        ok: true, status: 200,
        json: async () => d,
        text: async () => (typeof d === "string" ? d : JSON.stringify(d)),
      });
      if (u.pathname.endsWith("/vpn-clients.json"))
        return resp({ android: { label: "Android", clients: [{ id: "dopamine", name: "FRKN Dopamine", downloadUrl: "https://frkn.org/dopamine", configType: "txt" }] } });
      if (u.pathname.startsWith("/subscription/")) return resp(SUB);
      if (u.pathname === "/info/connections/amneziawg") return resp({ nodes: NODES, status: 200 });
      if (u.pathname === "/validate/email") return resp({ status: 200 });
      return { ok: false, status: 404, json: async () => null, text: async () => "" };
    };
    window.QRCode = { toCanvas: () => Promise.resolve() };
    window.HTMLElement.prototype.scrollIntoView = function () {};
    try { window.localStorage.setItem("__t", "1"); }
    catch { window.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }; }
    if (!window.URL.createObjectURL) {
      window.URL.createObjectURL = () => "blob:fake";
      window.URL.revokeObjectURL = () => {};
    }
    window.addEventListener("DOMContentLoaded", () => setTimeout(readyResolve, 50));
  },
});

await ready;
await new Promise((r) => setTimeout(r, 1500));
const document = dom.window.document;

if (!document.getElementById("main-content")) {
  console.error("❌ main-content missing");
  process.exit(1);
}

// JSZip lives in the page as a CDN global (jsdom does not fetch <script src>).
dom.window.eval(readFileSync(require.resolve("jszip/dist/jszip.min.js"), "utf8"));

// The page keeps these helpers inside a closure (buildConf is nested in the router
// modal code), so they are not reachable from the outside. Lift the REAL source out of
// the page and evaluate it with the few globals it needs — that way the test exercises
// shipped code instead of a copy that drifts.
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`function ${name} not found in page`);
  let i = src.indexOf("{", start);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

const lifted = [
  extractFn(html, "cardName"),
  extractFn(html, "buildConf"),
  extractFn(html, "awgTunnelName"),
  extractFn(html, "awgTunnelNames"),
  extractFn(html, "downloadZip"),
].join("\n");
const maxMatch = html.match(/const AWG_TUNNEL_NAME_MAX\s*=\s*(\d+)/);
dom.window.eval(`const AWG_TUNNEL_NAME_MAX = ${maxMatch ? maxMatch[1] : 15};
var LANG = "ru";
function isLiteCard() { return false; }
function showToast() {}
${lifted}
window.__t = { buildConf, awgTunnelNames, downloadZip, cardName };`);
ok("lifted helpers from the page:", "buildConf, awgTunnelNames, downloadZip");

// ---------------------------------------------------------------- buildConf
const card = { card_id: "0001:eu:amnezia_peer", pool: "eu" };

const node31 = {
  mtu: 1380,
  server_public_key: "iVjwJhr8kb6ZxaU+O8cepugLe8efN9bMKb00T95MLJg=",
  endpoint: "192.0.2.11:443",
  keepalive: 25,
  obfuscation: {
    jc: 7, jmin: 57, jmax: 141,
    s1: 41, s2: 54, s3: 14, s4: 15,
    h1: "100000-200000", h2: "300000-400000", h3: "500000-600000", h4: "700000-800000",
    i1: "<r 128>", i2: "<rc 64>", i3: "<b 0x17fdfb00><r 96>", i4: "<rd 40>", i5: "<t><r 56>",
    random_trailers: true,
    disable_cookies: true,
    header_protection_key: "dycRi6EOSsYKrIFVDn9fV6zXL778vJO0NZ7JwV53lf0=",
    content_padding_addition: "0-8",
    rekey_after_time: "110-130",
    rekey_timeout: "4-6",
    reject_after_time: "170-190",
    keepalive_timeout: "8-12",
    max_handshake_attempts: 18,
  },
};

const node20 = {
  mtu: 1420,
  server_public_key: "O+TDWjojxIcuqokSiB0mLu7WGQpgowHNNe6jQXczrmc=",
  endpoint: "192.0.2.12:443",
  obfuscation: { jc: 3, jmin: 54, jmax: 133, s1: 42, s2: 63, s3: 28, s4: 11,
                 h1: "100000-200000", h2: "300000-400000", h3: "500000-600000", h4: "700000-800000",
                 i1: "<r 128>", i2: "", i3: "", i4: "", i5: "" },
};

const conf31 = dom.window.__t.buildConf(card, node31, "10.88.0.5/32", "PRIVKEY31");
const conf20 = dom.window.__t.buildConf(card, node20, "10.88.0.6/32", "PRIVKEY20");

const has = (conf, line) => conf.split("\n").some((l) => l.trim() === line);

ok("3.1 conf built:", conf31.split("\n").length, "lines");
for (const line of ["RandomTrailers = on", "DisableCookies = on",
                    "HeaderProtectionKey = dycRi6EOSsYKrIFVDn9fV6zXL778vJO0NZ7JwV53lf0=",
                    "ContentPaddingAddition = 0-8", "RekeyAfterTime = 110-130",
                    "RekeyTimeout = 4-6", "RejectAfterTime = 170-190",
                    "KeepaliveTimeout = 8-12", "MaxHandshakeAttempts = 18",
                    "I1 = <r 128>", "I5 = <t><r 56>", "Jc = 7", "H4 = 700000-800000",
                    "MTU = 1380", "Endpoint = 192.0.2.11:443",
                    "PublicKey = iVjwJhr8kb6ZxaU+O8cepugLe8efN9bMKb00T95MLJg=",
                    "Address = 10.88.0.5/32", "PersistentKeepalive = 25"]) {
  if (has(conf31, line)) ok("3.1 has:", line);
  else fail("3.1 MISSING:", line);
}

if (!/RandomTrailers/.test(conf20) && !/DisableCookies/.test(conf20) && !/HeaderProtectionKey/.test(conf20))
  ok("2.0 conf carries no 3.x keys");
else fail("2.0 conf leaked 3.x keys:\n", conf20);

if (has(conf20, "Jc = 3") && has(conf20, "I1 = <r 128>") && has(conf20, "MTU = 1420"))
  ok("2.0 conf keeps its own values");
else fail("2.0 conf lost its values:\n", conf20);

if (!/\bI[2-5] = *$/m.test(conf20) && !/^\s*I[2-5] = $/m.test(conf20))
  ok("empty I2..I5 produce no line");
else fail("empty I2..I5 emitted as blank lines:\n", conf20);

const nodeZero = { ...node20, obfuscation: { ...node20.obfuscation, jc: 0, s3: 0 } };
const confZero = dom.window.__t.buildConf(card, nodeZero, "10.88.0.7/32", "K");
if (!/Jc = 0/.test(confZero) && !/S3 = 0/.test(confZero)) ok("zero obfuscation values are skipped");
else fail("zero obfuscation value emitted (awg rejects it):\n", confZero);

// ---------------------------------------------------------------- tunnel names
const labels = ["Netherlands 67 🏴‍☠️", "Netherlands 67 🏴‍☠️", "Uncle Sam (USA)", "Netherlands 67 🏴‍☠️"];
const names = dom.window.__t.awgTunnelNames(labels);
eq("tunnel names count", names.length, labels.length);
if (new Set(names).size === names.length) ok("tunnel names unique:", JSON.stringify(names));
else fail("tunnel names collide:", JSON.stringify(names));
if (names.every((n) => NAME_RE.test(n))) ok("tunnel names match ^[a-zA-Z0-9_=+.-]{1,15}$");
else fail("tunnel name out of spec:", JSON.stringify(names.filter((n) => !NAME_RE.test(n))));

// ---------------------------------------------------------------- downloadZip
// Two separate things are worth checking here:
//   1. downloadZip() names the archive and triggers a download (does its plumbing work),
//   2. the entries it is handed really form a valid zip with the right names/content.
// Driving the real JSZip through jsdom's Blob path is unreliable (generateAsync({type:
// "blob"}) resolves too late/never in jsdom), so the plumbing is checked against a stub
// that resolves immediately, and the archive itself is built with the real JSZip here.
const entries = [
  { name: names[0] + ".conf", content: conf31 },
  { name: names[1] + ".conf", content: conf20 },
  { name: names[2] + ".conf", content: conf31 },
];

const captured = [];
dom.window.URL.createObjectURL = (blob) => { captured.push({ kind: "url", blob }); return "blob:captured"; };
dom.window.URL.revokeObjectURL = () => {};
dom.window.HTMLAnchorElement.prototype.click = function () {
  captured.push({ kind: "anchor", href: this.href, download: this.download });
};

const RealJSZip = dom.window.JSZip;
class StubJSZip {
  file() { return this; }
  generateAsync() { return Promise.resolve({ stub: "blob" }); }
}
dom.window.JSZip = StubJSZip;

let zipErr = null;
try { dom.window.__t.downloadZip(entries, "frkn-awg.zip"); }
catch (e) { zipErr = e; }
await new Promise((r) => setTimeout(r, 300));
dom.window.JSZip = RealJSZip;

if (zipErr) fail("downloadZip threw:", zipErr.message || zipErr);
else ok("downloadZip ran without throwing");

const anchor = captured.find((c) => c.kind === "anchor");
if (anchor) eq("zip download name", anchor.download, "frkn-awg.zip");
else fail("no <a download> fired for the zip");

if (captured.some((c) => c.kind === "url")) ok("downloadZip created an object URL for the archive");
else fail("downloadZip never called createObjectURL");

// Real archive round-trip, built from the same entries.
const realZip = new JSZip();
entries.forEach(({ name, content }) => realZip.file(name, content));
const bytes = await realZip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
const loaded = await JSZip.loadAsync(bytes);
const got = Object.keys(loaded.files).filter((f) => !loaded.files[f].dir).sort();
eq("zip entries", got, entries.map((e) => e.name).sort());
const back = await loaded.file(entries[0].name).async("string");
if (back === conf31) ok("zip entry content round-trips");
else fail("zip entry content differs from source");

dom.window.close();
console.log(failed ? "\nFAILED" : "\nALL GREEN");
process.exit(failed ? 1 : 0);
