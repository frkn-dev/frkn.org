// e2e check: the cabinet must offer Dopamine for Hysteria2.
//
// Background: renderClientStep() had a hard-coded carve-out
//   if (selectedProtocol === "hysteria2" && client.id === "dopamine") return false;
// which hid Dopamine from the client list and made the picker disclaimer claim
// "Dopamine не поддерживает Hysteria2". The app does support it, so the copy lied.
//
// This test loads the real page in jsdom with the same stubs as awg-zip-test.mjs,
// picks Hysteria2 + Android and asserts:
//   * a Dopamine pill is rendered;
//   * the disclaimer does NOT contain "не поддерживает"/"does not support";
//   * it shows the "our app" recommendation instead.
//
// Run: cd tools/e2e && node hysteria2-dopamine-test.mjs
//      LANG=en node hysteria2-dopamine-test.mjs
import { JSDOM } from "jsdom";
import { readFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __dir = dirname(fileURLToPath(import.meta.url));
const LANG = process.env.LANG_OVERRIDE === "en" ? "en" : "ru";
const PAGE = process.env.PAGE_OVERRIDE
  ? resolve(process.env.PAGE_OVERRIDE)
  : resolve(
      __dir,
      LANG === "en" ? "../../en/subscription/index.html" : "../../subscription/index.html",
    );
const require = createRequire(import.meta.url);
const { SUB } = require("../mock-api/serve.js");

const html = readFileSync(PAGE, "utf8");
const cleanHtml = html
  .replace(/<link rel="stylesheet"[^>]*>/g, "")
  .replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/g, "");

let failed = false;
const fail = (...a) => { failed = true; console.error("❌", ...a); };
const ok = (...a) => console.log("✅", ...a);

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
        return resp({
          android: {
            label: "Android",
            clients: [
              { id: "dopamine", name: "FRKN Dopamine", downloadUrl: "https://frkn.org/dopamine", configType: "txt" },
              { id: "hiddify", name: "Hiddify", downloadUrl: "https://example.invalid", configType: "clash" },
            ],
          },
        });
      if (u.pathname.startsWith("/subscription/")) return resp(SUB);
      if (u.pathname === "/info/connections/amneziawg") return resp({ nodes: [], status: 200 });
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
const document = dom.window.document;
await new Promise((r) => setTimeout(r, 1500));

const modal = document.getElementById("openDeviceModal");
if (modal) modal.click();
await new Promise((r) => setTimeout(r, 150));

const protoBtn = [...document.querySelectorAll(".protocol-card")]
  .find((b) => /Hysteria2/i.test(b.textContent));
if (!protoBtn) { console.error("❌ Hysteria2 protocol card absent"); process.exit(1); }
protoBtn.click();
await new Promise((r) => setTimeout(r, 200));

const osBtn = [...document.querySelectorAll("#os-options .pill-button")][0];
if (!osBtn) { console.error("❌ OS pill missing"); process.exit(1); }
osBtn.click();
await new Promise((r) => setTimeout(r, 250));

const pills = [...document.querySelectorAll("#client-options .pill-button")]
  .map((b) => b.textContent.trim());
ok("client pills:", JSON.stringify(pills));

if (pills.some((p) => /Dopamine/i.test(p))) ok("Dopamine offered for Hysteria2");
else fail("Dopamine is MISSING for Hysteria2 — the carve-out is back");

const title = document.querySelector("#client-step .picker-disclaimer .picker-disclaimer-title");
const text = document.querySelector("#client-step .picker-disclaimer .picker-disclaimer-text");
const disclaimer = `${title ? title.textContent : ""} ${text ? text.textContent : ""}`.trim();
console.log("   disclaimer:", disclaimer.slice(0, 160));

if (/не поддерживает|does not support/i.test(disclaimer))
  fail("disclaimer still claims Dopamine does not support the protocol");
else ok("disclaimer no longer claims Dopamine does not support it");

if (/Рекомендуем|Recommend/i.test(disclaimer)) ok("disclaimer recommends our app");
else fail("disclaimer does not recommend our app");

dom.window.close();
process.exit(failed ? 1 : 0);
