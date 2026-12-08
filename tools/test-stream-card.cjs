const fs = require("node:fs"),
  assert = require("node:assert/strict"),
  C = require("../stream-card");
const html = fs.readFileSync("index.html", "utf8"),
  required = require("../session").required,
  totalExp = (s) => {
    let n = s.exp;
    for (let i = 1; i < s.level; i++) n += required(i);
    return n;
  };
assert.match(html, /<span class="label">Session totals<\/span>/);
assert.doesNotMatch(html, /id="mesoRate"/);
assert.doesNotMatch(html, /id="mesoNet"/);
assert.doesNotMatch(html, /id="hpPotionCost"/);
assert.match(html, /id="netProfit"/);
assert.match(html, /Rates are map-specific; meso rates exclude transitions/);
const now = Date.now(),
  state = {
    running: true,
    updatedAt: now,
    level: 32,
    mesoStartAmount: 1200000,
    mesoSamples: [
      { amount: 1200000, t: now - 60000 },
      { amount: 1300000, t: now },
    ],
    samples: [
      { level: 32, exp: 1000, t: now - 60000 },
      { level: 32, exp: 2000, t: now },
    ],
  };
const knownPotionCosts = {
  enabled: true,
  updatedAt: now,
  items: [
    { group: "hp", price: 50, rate: 480, lastReadAt: now },
    { group: "mp", price: 220, rate: 240, lastReadAt: now },
  ],
};
assert.deepEqual(C.potionCostRates(knownPotionCosts, now), { hp: 24000, mp: 52800 });
assert.deepEqual(
  C.potionCostRates({
    enabled: true,
    updatedAt: now,
    items: [{ group: "both", price: 100, rate: 2, lastReadAt: now }],
  }, now),
  { hp: 100, mp: 100 },
  "Combined HP/MP potion cost is split evenly across the stream card's separate rows",
);
assert.equal(
  C.potionCostRates({ ...knownPotionCosts, items: [...knownPotionCosts.items, { group: "hp", price: null, rate: 1, lastReadAt: now }] }, now).hp,
  null,
  "Unknown tracked prices must not understate an HP cost total",
);
assert.deepEqual(C.potionCostRates({ ...knownPotionCosts, updatedAt: now - 26000 }, now), { hp: null, mp: null });
let m = C.metrics(state, now, required, totalExp);
assert.equal(m.level, "32");
assert.equal(m.rate, "60,000");
assert.equal(m.status, "TRACKING");
assert.ok(m.percent > 1 && m.percent < 2);
assert.notEqual(m.eta, "Waiting for EXP");
assert.equal(
  C.metrics({ ...state, running: false }, now, required, totalExp).status,
  "PAUSED",
);
assert.equal(
  C.metrics(
    {
      ...state,
      samples: state.samples.map((s) => ({ ...s, estimated: true })),
    },
    now,
    required,
    totalExp,
  ).rate,
  "~60,000",
  "Percentage-only rates must be marked approximate on stream cards",
);
assert.equal(
  C.metrics(state, now + 21000, required, totalExp).status,
  "TRACKER OFFLINE",
);
assert.equal(C.metrics({}, now, required, totalExp).level, "—");
assert.deepEqual(
  C.mesoMetrics(
    { mesoSamples: [{ amount: 1200000, t: now - 60000 }, { amount: 1300000, t: now }] },
    now,
  ),
  { amount: "1,300,000", rate: "+6M", rateValue: 6000000 },
  "Meso balance and trailing hourly rate render independently",
);
assert.equal(
  C.mesoMetrics({ mesoSamples: [{ amount: 1200000, t: now - 180000 }] }, now).amount,
  "—",
  "Stale meso totals are not presented as current",
);
assert.equal(
  C.mesoMetrics(
    { mesoSamples: [
      { amount: 1000, t: now - 360000 },
      { amount: 1200, t: now - 200000 },
      { amount: 1500, t: now - 100000 },
      { amount: 1600, t: now },
    ] },
    now,
  ).rateValue,
  7200,
  "Meso hourly rate excludes readings older than the trailing five-minute window",
);
assert.equal(
  C.mesoMetrics(
    { mesoSamples: [
      { amount: 1000, t: now - 400000 },
      { amount: 1600, t: now },
    ] },
    now,
  ).rateValue,
  null,
  "Meso hourly rate does not fall back to an out-of-window baseline",
);
const currentVisit = { start: now - 120000, end: now, active: true };
assert.equal(
  C.mesoMetrics(
    { mesoSamples: [
      { amount: 1000000, t: now - 180000 },
      { amount: 1200, t: now - 60000 },
      { amount: 1300, t: now },
    ] },
    now,
    currentVisit,
  ).rateValue,
  6000,
  "Stream-card meso/hour excludes balance readings from the previous map",
);
assert.equal(
  C.metrics(
    {
      ...state,
      samples: [
        { level: 32, exp: 50000, t: now - 180000 },
        { level: 32, exp: 1000, t: now - 60000 },
        { level: 32, exp: 2000, t: now },
      ],
    },
    now,
    required,
    totalExp,
    currentVisit,
  ).rate,
  "60,000",
  "Stream-card EXP/hour uses only samples from the current map visit",
);
const QuickslotSession = require("../quickslot-session"),
  profileKey = QuickslotSession.STORE_KEYS[0],
  activePotionSnapshot = {
    enabled: true,
    updatedAt: now,
    inventoryKey: profileKey,
  },
  activePotionStorage = {
    getItem: (key) => key === profileKey
      ? JSON.stringify({ items: [{
          potionType: "red",
          unitCost: 50,
          usageSamples: [
            { t: now - 20000, seconds: 20, used: 1 },
            { t: now, seconds: 20, used: 2 },
          ],
        }] })
      : null,
  };
const scopedPotionRates = C.potionCostRates(
  activePotionSnapshot,
  now,
  { ...currentVisit, start: now - 30000 },
  activePotionStorage,
);
assert.ok(Math.abs(scopedPotionRates.hp - 15000) < 0.01);
assert.equal(scopedPotionRates.mp, null);
const combinedPotionStorage = {
    getItem: (key) => key === profileKey
      ? JSON.stringify({ items: [{
          potionType: "both",
          unitCost: 500,
          usageSamples: [
            { t: now - 20000, seconds: 20, used: 1 },
            { t: now, seconds: 20, used: 1 },
          ],
        }] })
      : null,
  },
  combinedPotionRates = C.potionCostRates(
    activePotionSnapshot,
    now,
    { ...currentVisit, start: now - 30000 },
    combinedPotionStorage,
  );
assert.equal(combinedPotionRates.hp, 45000);
assert.equal(combinedPotionRates.mp, 45000);
assert.equal(
  C.metrics({ level: 100, samples: [] }, now, required, totalExp).eta,
  "MAX LEVEL",
);
assert.equal(
  C.metrics(
    {
      ...state,
      samples: [
        { level: 31, exp: 108000, t: now - 60000 },
        { level: 32, exp: 100, t: now },
      ],
    },
    now,
    required,
    totalExp,
  ).rate,
  "34,800",
  "Level-up rate uses total EXP",
);
assert.equal(
  C.metrics(
    { ...state, samples: [{ level: 32, exp: 1000, t: now - 600000 }] },
    now,
    required,
    totalExp,
  ).rate,
  "—",
  "Old samples must not show a live rate",
);
assert.equal(
  C.metrics(
    {
      samples: [
        { level: 32, exp: -1, t: now },
        { level: 32, exp: 0, t: now + 60000 },
      ],
    },
    now,
    required,
    totalExp,
  ).level,
  "—",
);

// Boot the actual stream URL: it must only render, never request capture or write session data.
const nodes = new Map(),
  events = new Map(),
  intervals = [];
const bodyClasses = new Set(["dashboard"]);
const potionSnapshots = new Map([
  ["maple-track-potion-costs-v1", JSON.stringify(knownPotionCosts)],
]);
const faSnapshots = new Map();
let writes = 0,
  stored = JSON.stringify(state);
const q = (id) => {
  if (!nodes.has(id))
    nodes.set(id, {
      style: {},
      setAttribute(name, value) {
        this[name] = value;
      },
      classList: {
        add(name) { if (id === "body") bodyClasses.add(name); },
        remove(name) { if (id === "body") bodyClasses.delete(name); },
        toggle(name, force) {
          if (id !== "body") return;
          if (force) bodyClasses.add(name);
          else bodyClasses.delete(name);
        },
      },
      innerHTML: "",
    });
  return nodes.get(id);
};
const storage = {
  getItem: (k) => faSnapshots.get(k) ?? potionSnapshots.get(k) ?? stored,
  setItem() {
    writes++;
  },
};
const win = {
  innerWidth: 280,
  innerHeight: 600,
  location: { search: "?stream=1&bottom=1" },
  addEventListener: (name, fn) => events.set(name, fn),
  removeEventListener: (name) => events.delete(name),
  setInterval(fn, ms) {
    intervals.push({ fn, ms });
    return 1;
  },
  clearInterval(id) {
    assert.equal(id, 1);
  },
};
const context = {
  document: { querySelector: q, body: q("body") },
  window: win,
  location: { search: "?stream=1&bottom=1" },
  URLSearchParams,
  localStorage: storage,
  MapleStreamCard: C,
  setInterval() {
    throw Error("Dashboard loop must not run in the stream card");
  },
  navigator: {
    mediaDevices: {
      getDisplayMedia() {
        throw Error("Card must not capture");
      },
    },
  },
};
require("../app").mount({
  document: context.document,
  window: win,
  storage,
  location: context.location,
  navigator: context.navigator,
});
assert.deepEqual([...bodyClasses].sort(), ["stream-card", "stream-bottom-panel"].sort());
assert.equal(writes, 0);
assert.equal(q("#cardLevel").textContent, "32");
assert.equal(q("#cardStatus")["aria-label"], "Tracker online");
assert.equal(q("#cardRate").textContent, "—", "Rates stay blank without a recognized map visit");
assert.equal(q("#cardMapName").textContent, "MAP · SEARCHING FOR MAP");
assert.match(q(".app").innerHTML, /<div class="stream-metrics-line">/);
assert.equal(q("#cardHpPotionCost").textContent, "—");
assert.equal(q("#cardMpPotionCost").textContent, "—");
assert.equal(q("#cardMesoRate").textContent, "—");
for (const id of ["cardHpPotionCost", "cardMpPotionCost", "cardMesoRate"])
  assert.ok(q(".app").innerHTML.includes(`id="${id}"`));
assert.match(q(".app").innerHTML, /TRAILING 5 MIN/);
assert.match(q(".app").innerHTML, /HP COST \/ HR/);
assert.match(q(".app").innerHTML, /MP COST \/ HR/);
assert.match(q(".app").innerHTML, /MESO CHANGE \/ HR/);
assert.doesNotMatch(q(".app").innerHTML, /POTION SPENT/);
assert.doesNotMatch(q(".app").innerHTML, /HP\+MP/);
assert.match(q(".app").innerHTML, /CURRENT MAP RATES/);
assert.equal(q(".stream-card-stage").style.width, "600px");
assert.equal(q(".stream-card-stage").style.height, "100px");
assert.match(fs.readFileSync("dashboard.js", "utf8"), /#netProfit/);
assert.match(html, /id="faVisualTint" checked[^>]*> Glow card green when FA is ready/);
const streamCss = fs.readFileSync("stream-card.css", "utf8");
assert.match(streamCss, /stream-fa-ready-edge-pulse/);
assert.match(streamCss, /stream-fa-ready-header-pulse/);
assert.match(streamCss, /stream-fa-ready-dot-pulse/);
assert.match(streamCss, /stream-fa-ready \.stream-status::before/);
assert.match(streamCss, /prefers-reduced-motion: reduce/);
assert.match(streamCss, /#218b38/);
assert.match(streamCss, /0 0 32px 12px rgba\(45, 185, 32, \.96\)/,
  "The ready pulse uses a high-contrast green inner edge that remains visible in the compact window");
faSnapshots.set("maple-track-fa-ready-alert-v1", JSON.stringify({ phase: "ready", alerted: true }));
events.get("storage")({ key: "maple-track-fa-ready-alert-v1" });
assert.equal(bodyClasses.has("stream-fa-ready"), true, "FA ready state glows the on-top card green");
faSnapshots.set("maple-track-fa-ready-visual-tint-v1", "false");
events.get("storage")({ key: "maple-track-fa-ready-visual-tint-v1" });
assert.equal(bodyClasses.has("stream-fa-ready"), false, "The green ready glow can be disabled");
faSnapshots.set("maple-track-fa-ready-visual-tint-v1", "true");
events.get("storage")({ key: "maple-track-fa-ready-visual-tint-v1" });
assert.equal(bodyClasses.has("stream-fa-ready"), true);
faSnapshots.set("maple-track-fa-ready-alert-v1", JSON.stringify({ phase: "not-ready", alerted: false }));
events.get("storage")({ key: "maple-track-fa-ready-alert-v1" });
assert.equal(bodyClasses.has("stream-fa-ready"), false, "Tint clears when FA is no longer ready");
stored = JSON.stringify({
  ...state,
  startAt: now - 60000,
  mapName: "Kerning City Subway · Line 1 Area 1",
  mapHistory: [{ t: now - 60000, name: "Kerning City Subway · Line 1 Area 1" }],
});
events.get("storage")({ key: "maple-track-v1" });
assert.equal(
  q("#cardMapName").textContent,
  "MAP · Kerning City Subway · Line 1 Area 1",
  "Recognized map names sync from the main dashboard into the stream card",
);
assert.equal(q("#cardRate").textContent, "60,000");
assert.equal(q("#cardMesoRate").textContent, "+6M");
assert.equal(intervals[0].ms, 5000);
stored = JSON.stringify({ ...state, samples: [], level: 56, running: false });
events.get("storage")({ key: "maple-track-v1" });
assert.equal(q("#cardLevel").textContent, "56");
assert.equal(q("#cardStatus").textContent, "PAUSED");
assert.equal(q("#cardStatus")["aria-label"], "Tracker paused");
potionSnapshots.set("maple-track-potion-costs-v1", JSON.stringify({ enabled: false, updatedAt: now, items: knownPotionCosts.items }));
events.get("storage")({ key: "maple-track-potion-costs-v1" });
assert.equal(q("#cardHpPotionCost").textContent, "—");
assert.equal(q("#cardMpPotionCost").textContent, "—");
assert.equal(q("#cardMesoRate").textContent, "—");
potionSnapshots.set("maple-track-potion-costs-v1", "invalid");
events.get("storage")({ key: "maple-track-potion-costs-v1" });
assert.equal(q("#cardHpPotionCost").textContent, "—");
assert.equal(q("#cardMpPotionCost").textContent, "—");
stored = "invalid";
events.get("storage")({ key: null });
assert.equal(
  q("#cardLevel").textContent,
  "—",
  "Cleared or malformed storage must reset the card",
);
events.get("pagehide")();
assert.equal(events.has("storage"), false);
assert.ok(
  html.includes(fs.readFileSync("stream-card.js", "utf8")),
  "Embedded stream card must match tested source",
);
console.log(
  "Stream card: EXP and meso rates, split estimated HP/MP potion costs, level-ups, ETA, storage sync, read-only startup and cleanup passed.",
);

// Thirty-second normalization, level-up totals, gaps, invalid readings and percentage precision.
let g = C.graph(
  {
    samples: [
      { level: 32, exp: 100, t: now - 20000 },
      { level: 32, exp: 140, t: now - 10000 },
      { level: 32, exp: 200, t: now },
    ],
  },
  now,
  totalExp,
);
assert.deepEqual(
  g.points.map((p) => p.value),
  [120, 180],
);
assert.ok(g.path.startsWith("M"));
assert.ok(g.path.includes("L"));
assert.equal(
  C.graph(state, now, totalExp).points.length,
  0,
  "Long gaps must not invent ten-second gains",
);
assert.equal(
  C.graph(
    {
      samples: [
        { level: 32, exp: 100, t: now - 5000 },
        { level: 32, exp: 140, t: now },
      ],
    },
    now,
    totalExp,
  ).points[0].value,
  240,
);
assert.equal(
  C.graph(
    {
      samples: [
        { level: 31, exp: required(31) - 100, t: now - 10000 },
        { level: 32, exp: 50, t: now, estimated: true },
      ],
    },
    now,
    totalExp,
  ).points[0].value,
  450,
);
assert.equal(
  C.graph(
    {
      samples: [
        { level: 32, exp: 100, t: now - 10000 },
        { level: 32, exp: 50, t: now },
      ],
    },
    now,
    totalExp,
  ).points.length,
  0,
);
assert.equal(C.graph({}, now, totalExp).path, "");

assert.ok(g.max >= Math.max(...g.points.map((p) => p.value)));
assert.ok(
  Number(q("#cardAxisTop").textContent) > 0,
  "Graph Y axis renders a positive upper bound",
);

assert.equal(
  C.graph(
    {
      samples: [
        { level: 32, exp: 100, t: now - 30000 },
        { level: 32, exp: 190, t: now },
      ],
    },
    now,
    totalExp,
  ).points[0].value,
  90,
  "Thirty-second samples remain connected and show actual gain",
);
