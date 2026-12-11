const assert = require("node:assert/strict"),
  MobSpawn = require("../mob-spawn");

function image(markerPoints = []) {
  const width = 400, height = 300,
    data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data[i + 3] = 255;
  for (const [cx, cy] of markerPoints) for (let y = cy; y < cy + 3; y++) for (let x = cx; x < cx + 3; x++) {
    const i = (y * width + x) * 4;
    data[i] = 230; data[i + 1] = 35; data[i + 2] = 30; data[i + 3] = 255;
  }
  return { width, height, data };
}

const blank = image(),
  twoMobs = image([[12, 22], [34, 22]]),
  threeMobs = image([[12, 22], [34, 22], [56, 22]]);
assert.equal(MobSpawn.countMarkers(blank), 0);
assert.equal(MobSpawn.countMarkers(twoMobs), 2);
assert.equal(MobSpawn.countMarkers(image([[12, 22], [34, 22], [56, 22], [78, 22]])), 4);
assert.equal(MobSpawn.countMarkers({ width: 2, height: 2, data: new Uint8ClampedArray(16) }), null);
assert.equal(MobSpawn.SPAWN_INTERVAL_MS, 7500);

let now = 10000, latest;
const tracker = MobSpawn.create({ now: () => now, onChange: (state) => { latest = state; } });
tracker.observe(twoMobs, "Victoria Road · Henesys", true);
assert.equal(latest.status, "waiting-markers");
now += 2000;
tracker.observe(threeMobs, "Victoria Road · Henesys", true);
assert.equal(latest.lastSpawnAt, null, "A single changing frame is not accepted as a spawn signal");
now += 2000;
tracker.observe(threeMobs, "Victoria Road · Henesys", true);
assert.equal(latest.status, "tracking");
assert.equal(latest.lastSpawnAt, now);

now += 2000;
tracker.observe(twoMobs, "Victoria Road · Henesys", true);
now += 2000;
tracker.observe(threeMobs, "Victoria Road · Henesys", true);
now += 2000;
tracker.observe(threeMobs, "Victoria Road · Henesys", true);
assert.equal(latest.status, "tracking");
assert.equal(latest.intervalMs, 7500);
assert.equal(latest.seconds, 8);
now += 1000;
assert.equal(tracker.snapshot().seconds, 7);
now += 5500;
assert.equal(tracker.snapshot().status, "due", "Due is only a brief warning at the cycle boundary");
assert.equal(MobSpawn.label(tracker.snapshot()), "DUE");
now += 1000;
assert.equal(tracker.snapshot().status, "tracking", "Timer advances into the next fixed cycle instead of sticking on due");
assert.equal(tracker.snapshot().seconds, 8);

tracker.observe(threeMobs, "Hidden Street · Monkey Forest I", true);
assert.equal(latest.mapName, "Hidden Street · Monkey Forest I");
assert.equal(latest.status, "waiting-markers", "Map changes restart marker detection");
tracker.reset();
assert.equal(latest.status, "waiting-map");

const saved = new Map([[MobSpawn.KEY, JSON.stringify({
  mapName: "Maple Road · Snail Hunting Ground I",
  lastSpawnAt: 10000,
  intervalMs: 120000,
  nextAt: 130000,
})]]);
const restored = MobSpawn.read({ getItem: (key) => saved.get(key) }, 12000);
assert.equal(restored.seconds, 6);
assert.equal(restored.intervalMs, 7500, "Legacy learned intervals are ignored");
assert.equal(restored.nextAt, 17500);
console.log("Mob spawn timer: minimap marker counting, debounce, fixed cadence, countdown rollover and map reset passed.");
