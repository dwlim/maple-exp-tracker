const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  { render } = require("./embed-script.cjs");
const html = fs.readFileSync("index.html", "utf8"),
  source = fs.readFileSync("hud-regions.js", "utf8"),
  next = render(html, "HUD REGIONS", source);
for (const stylesheet of ["app.css", "dashboard.css", "stream-card.css"]) {
  assert.match(
    html,
    new RegExp(`<link\\s+rel="stylesheet"\\s+href="\\./${stylesheet}"\\s*\\/>`),
    `${stylesheet} is linked from the app`,
  );
  assert.ok(fs.existsSync(stylesheet), `${stylesheet} is present`);
  assert.match(
    fs.readFileSync(".github/workflows/pages.yml", "utf8"),
    new RegExp(`cp ${stylesheet} _site/${stylesheet}`),
    `Pages deployment publishes ${stylesheet}`,
  );
}
assert.doesNotMatch(html, /<style\b/i, "Application styles live in external stylesheets");
assert.match(html, /<body class="dashboard">/, "Dashboard styling has an explicit page scope");
assert.match(
  fs.readFileSync("stream-card.css", "utf8"),
  /body\.stream-card \.stream-panel/,
  "Stream-card styles are isolated in their own stylesheet",
);
assert.match(
  fs.readFileSync("stream-card.css", "utf8"),
  /body\.stream-card \.stream-status\s*\{\s*position: absolute;\s*top: 50%;\s*right: 10px;\s*transform: translateY\(-50%\);[\s\S]*?gap: 0;\s*line-height: 0;/,
  "Stream-card status is a right-aligned, vertically centered indicator",
);
assert.match(
  fs.readFileSync("stream-card.css", "utf8"),
  /stream-status\[data-state="online"\]::before\s*\{\s*background: #[0-9a-f]+;\s*\}[\s\S]*?stream-status\[data-state="paused"\]::before\s*\{\s*background: #[0-9a-f]+;/,
  "Stream-card has distinct online and paused indicator colors",
);
assert.doesNotMatch(
  fs.readFileSync("dashboard.css", "utf8"),
  /\.stream-panel/,
  "Dashboard stylesheet does not own stream-card presentation",
);
assert.doesNotMatch(
  fs.readFileSync("app.css", "utf8"),
  /\.stream-panel|body\.stream-card/,
  "Base stylesheet does not own stream-card presentation",
);
assert.doesNotMatch(
  fs.readFileSync("dashboard.css", "utf8"),
  /body:not\(\.stream-card\)/,
  "Dashboard styles use the explicit dashboard scope",
);
assert.equal(
  render(next, "HUD REGIONS", source),
  next,
  "Embedding must be idempotent",
);
const order = (s) =>
  [...s.matchAll(/<!-- ([A-Z ]+) START -->/g)].map((m) => m[1]);
assert.deepEqual(
  order(next),
  order(html),
  "Rebuilding a module must preserve script order",
);
assert.equal(
  next.slice(next.indexOf("</head>")),
  html.slice(html.indexOf("</head>")),
  "Embedding never changes application code or markup",
);
assert.throws(
  () => render("<head></head>", "HUD REGIONS", source),
  /Missing or duplicate/,
);
console.log(
  "Build: deterministic embedding, module order, application preservation and missing markers passed.",
);
// Run the assembled browser scripts in order; behavioral tests above import modules directly.
const vm = require("node:vm"),
  { dom } = require("./test-helpers.cjs"),
  d = dom(),
  store = new Map();
const browser = {
  ...d.window,
  document: d.document,
  navigator: {},
  location: { search: "", href: "https://example.test/maple-exp-tracker/" },
  localStorage: {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, v),
  },
  URLSearchParams,
  URL,
  console,
  Uint8ClampedArray,
  Uint8Array,
  Float32Array,
  Uint32Array,
  Map,
  Set,
  Date,
};
browser.window = browser;
vm.createContext(browser);
for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g))
  vm.runInContext(script[1], browser);
assert.equal(
  d.node("#liveState").textContent,
  "READY",
  "Assembled browser script order must boot the dashboard",
);
assert.ok(d.events.has("#shareGameBtn:click"));
assert.deepEqual(d.timers.map((timer) => timer.ms), [1000, 5000, 10000]);
console.log("Assembled browser entry point boots with the embedded modules.");
