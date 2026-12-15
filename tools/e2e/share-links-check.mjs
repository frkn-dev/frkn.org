// Replay the cabinet's «Ссылки друзьям» modal and assert what it hands to a
// recipient. The recipient's app accepts only FRKN deep links, so a bare
// `share_token` is a dead end: every kind must be copied as a link the app
// already imports — `frkn://sub/shared/<uuid>` for a whole subscription or a
// region, `frkn://conn/<4x4 token>` for one server.
//
// Usage: node share-links-check.mjs ../../subscription/index.html
import fs from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";

const html = fs.readFileSync(process.argv[2], "utf8");
const SUB = "ed741c5a-ce4f-431e-9af3-918d12beb4ff";
const ALL_TOKEN = "37bb67c6693f4da1a1510cfaacfc2baf";
const CONN_TOKEN = "meazfhj0hjha3dwq";
const SUB_TOKEN = "11112222-3333-4444-5555-666677778888";
const NEW_TOKEN = "aaaabbbbccccdddd1111222233334444";

let clipboard = "";
const json = (data) => ({
  ok: true,
  status: 200,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

// Stubs must exist before the page's own scripts run: a big page script is
// strict-mode, so re-evaluating it with window.eval() would keep its
// declarations in the eval scope and the modal handlers would never exist.
const virtualConsole = new VirtualConsole();
if (process.env.DEBUG) {
  virtualConsole.on("jsdomError", (e) => console.log("jsdomError:", String(e.message).slice(0, 300)));
}

const dom = new JSDOM(html, {
  virtualConsole,
  url: `https://frkn.org/subscription/?id=${SUB}`,
  runScripts: "dangerously",
  pretendToBeVisual: true,
  beforeParse(window) {
    window.navigator.clipboard = {
      writeText: async (text) => {
        clipboard = String(text);
      },
    };
    window.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("/devices/shares")) {
        return json({
          shares: [
            { share_token: ALL_TOKEN, kind: "all", label: "Friend", suspended: false, expires_at: null, traffic_limit: null, max_devices: null },
            { share_token: CONN_TOKEN, kind: "conn", label: "dimario", suspended: false, expires_at: null, traffic_limit: null, max_devices: null },
            { share_token: SUB_TOKEN, kind: "sub", label: "Region", suspended: false, expires_at: null, traffic_limit: null, max_devices: null },
          ],
        });
      }
      if (u.includes("/devices/share/all") && opts.method === "POST") {
        return json({ response: { share_token: NEW_TOKEN } });
      }
      return json({});
    };
    // Helpers that live in /scripts/utils.js (not loaded here) — the share
    // modal calls them, and a missing global would look like an api failure.
    window.generateTraceId = () => "probe-trace";
    window.formatBytes = (n) => `${Math.round(Number(n) / 1048576)} MB`;
    window.localStorage.setItem("frkn_lang", "ru");
  },
});

const { window } = dom;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(1200);

// The modal wiring lives inside the page's own DOMContentLoaded callback, so
// its helpers are not globals — assert on what the DOM shows, not on `window`.
const doc = window.document;
doc.getElementById("openSharesModal").click();
await wait(400);

if (doc.getElementById("shares-modal").classList.contains("hidden")) {
  console.log("FAIL the shares modal did not open — the page script never wired it");
  process.exit(1);
}

const listEl = doc.getElementById("shares-list");
if (process.env.DEBUG) {
  console.log("list children:", listEl.children.length, "text:", (listEl.innerText || "").slice(0, 120));
}
const rows = [...doc.querySelectorAll("#shares-list > div")];
const visibleLinks = rows
  .map((row) =>
    [...row.querySelectorAll("div")]
      .map((d) => d.innerText || "")
      .find((t) => t.startsWith("frkn://")),
  )
  .filter(Boolean);

const copyButtons = [...doc.querySelectorAll("#shares-list button")].filter(
  (b) => ["Копировать", "Copy"].includes(b.innerText),
);
const copied = [];
for (const btn of copyButtons) {
  btn.click();
  await wait(20);
  copied.push(clipboard);
  clipboard = "";
}

// Creating a link must copy a link too, not the raw token.
doc.getElementById("share-label").value = "Check";
doc.getElementById("create-share-btn").click();
await wait(400);
const createdCopy = clipboard;

const expected = [
  `frkn://sub/shared/${ALL_TOKEN}`,
  "frkn://conn/meaz-fhj0-hjha-3dwq",
  `frkn://sub/shared/${SUB_TOKEN}`,
];

const checks = {
  "три строки в списке": rows.length === 3,
  "в строке видна ссылка": JSON.stringify(visibleLinks) === JSON.stringify(expected),
  "кнопка Копировать даёт ссылки": JSON.stringify(copied) === JSON.stringify(expected),
  "создание копирует ссылку": createdCopy === `frkn://sub/shared/${NEW_TOKEN}`,
};

console.log(JSON.stringify({ visibleLinks, copied, createdCopy }, null, 2));
for (const [name, ok] of Object.entries(checks)) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
}
const allOk = Object.values(checks).every(Boolean);
console.log(allOk ? "PASS" : "FAIL");
process.exit(allOk ? 0 : 1);
