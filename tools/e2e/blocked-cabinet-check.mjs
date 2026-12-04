// Replay the deployed cabinet page with a blocked-subscription payload and
// assert what the page actually renders. No prod data touched: `fetch` is
// stubbed with the body api 0.7.77 returns for a row that is soft-deleted but
// still in memory (the window right after a support block, before a restart).
import fs from "node:fs";
import { JSDOM } from "jsdom";

const html = fs.readFileSync(process.argv[2], "utf8");
const SUB = "ebdc73f7-c8f8-4870-b814-ed335d1d705c";

const body = {
  id: SUB,
  expires: "2027-01-02T13:36:08.660305Z",
  days: 29,
  ref_code: "ed335d1d705c",
  locations: [],
  downlink: 0,
  uplink: 0,
  daily_downlink: 0,
  daily_uplink: 0,
  monthly_downlink: 0,
  monthly_uplink: 0,
  limit_bytes: 0,
  plan_kind: "standard",
  product: "standard",
  used_bytes: 169710394,
  remaining_bytes: null,
  env_traffic: [],
  connections: [],
  plans: [
    { plan: "standard", title: "Standard", active: true, expires_at: "2027-01-02T13:36:08Z", traffic_used: 169710394, traffic_limit: null, purchasable: true },
    { plan: "lite", title: "Super Duper", active: false, expires_at: null, traffic_used: 0, traffic_limit: null, purchasable: true },
  ],
  shared_subs: [],
  scope: null,
  premium: null,
  is_child: false,
  own_nodes_limit: 0,
  parent_id: null,
  plane: "v2",
  is_deleted: true,
  v2_since: null,
  traffic_exhausted: false,
};

const dom = new JSDOM(html, {
  url: `https://frkn.org/subscription/?id=${SUB}`,
  runScripts: "outside-only",
  pretendToBeVisual: true,
});
const { window } = dom;

window.fetch = async (url) => {
  const u = String(url);
  const json = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
  if (u.includes("/subscription/") && !u.includes("/traffic") && !u.includes("/trial")) return json(body);
  return json({});
};
window.localStorage.setItem("frkn_lang", "ru");

// Run the page's own inline script.
const scripts = [...window.document.querySelectorAll("script:not([src])")];
for (const s of scripts) {
  try { window.eval(s.textContent); } catch (e) { /* page's own globals */ }
}

await new Promise((r) => setTimeout(r, 1500));

// jsdom implements `innerText` as a plain property: assigning it does not
// update `textContent`, so the rendered string cannot be read back from the
// DOM. Assert on what jsdom does model exactly — the pill's class, the banner
// markup and the hidden plans card — and read the text from `innerText`.
const statusEl = window.document.getElementById("status-text");
const status = statusEl?.innerText;
const statusClass = statusEl?.className || "";
const bannerEl = window.document.getElementById("urgency-banner");
const banner = bannerEl?.textContent || "";
const plansHidden = window.document.getElementById("plans-card")?.classList.contains("hidden");
const bannerHtml = (window.document.body.innerHTML.match(/Подписка заблокирована поддержкой/) || []).length;

console.log(
  JSON.stringify({ status, statusClass, banner: banner.slice(0, 70), bannerHtml, plansHidden }, null, 2),
);

const ok =
  status === "Заблокирована" &&
  statusClass.includes("status-expired") &&
  plansHidden === true &&
  bannerHtml === 1;
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
