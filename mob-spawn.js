(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MapleMobSpawn = factory();
})(typeof window === "undefined" ? globalThis : window, function () {
  "use strict";

  const KEY = "maple-track-mob-spawn-v1";
  const MIN_INTERVAL_MS = 5000;
  const MAX_INTERVAL_MS = 120000;

  // The minimap sits in the upper-left of the shared MapleStory window. Red
  // monster markers are counted from this small, downsampled region only.
  function countMarkers(image) {
    if (!image?.data || !Number.isFinite(image.width) || !Number.isFinite(image.height)) return null;
    const left = 0,
      top = Math.floor(image.height * 0.04),
      right = Math.max(1, Math.floor(image.width * 0.22)),
      bottom = Math.min(image.height, Math.floor(image.height * 0.25)),
      width = right - left,
      height = bottom - top;
    if (width < 4 || height < 4 || image.data.length < image.width * image.height * 4) return null;

    const visited = new Uint8Array(width * height),
      isRed = (x, y) => {
        const i = ((y + top) * image.width + x + left) * 4,
          r = image.data[i], g = image.data[i + 1], b = image.data[i + 2];
        return r >= 145 && g <= 105 && b <= 105 && r >= g * 1.45 && r >= b * 1.35;
      };
    let markers = 0;
    const queue = new Int32Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (visited[start] || !isRed(x, y)) continue;
      let head = 0, tail = 0, minX = x, maxX = x, minY = y, maxY = y;
      queue[tail++] = start;
      visited[start] = 1;
      while (head < tail) {
        const current = queue[head++], cx = current % width, cy = Math.floor(current / width);
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx);
        minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const ni = ny * width + nx;
          if (visited[ni] || !isRed(nx, ny)) continue;
          visited[ni] = 1;
          queue[tail++] = ni;
        }
      }
      // Reject UI text, outlines, and other large red regions. At probe scale,
      // a minimap mob marker is a compact connected blob.
      const boxW = maxX - minX + 1, boxH = maxY - minY + 1;
      if (tail >= 2 && tail <= 36 && boxW <= 9 && boxH <= 9) markers++;
    }
    return markers;
  }

  function median(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function snapshot(state, now = Date.now()) {
    if (!state?.mapName) return { mapName: "", status: "waiting-map", seconds: null, lastSpawnAt: null, nextAt: null, intervalMs: null };
    if (!state.nextAt || !state.intervalMs)
      return { mapName: state.mapName, status: state.lastSpawnAt ? "calibrating" : "waiting-markers", seconds: null, lastSpawnAt: state.lastSpawnAt || null, nextAt: null, intervalMs: null };
    return {
      mapName: state.mapName,
      status: now >= state.nextAt ? "due" : "tracking",
      seconds: Math.max(0, Math.ceil((state.nextAt - now) / 1000)),
      lastSpawnAt: state.lastSpawnAt,
      intervalMs: state.intervalMs,
      nextAt: state.nextAt,
    };
  }

  function read(storage, now = Date.now()) {
    let state = null;
    try { state = JSON.parse(storage?.getItem(KEY) || "null"); } catch {}
    return snapshot(state, now);
  }

  function label(value) {
    if (value?.status === "tracking") return `~${value.seconds}s`;
    if (value?.status === "due") return "DUE";
    if (value?.status === "calibrating") return "LEARNING";
    if (value?.status === "waiting-map") return "WAITING FOR MAP";
    if (value?.status === "waiting-markers") return "WAITING FOR SPAWNS";
    return "WAITING FOR MOB SIGNAL";
  }

  function create({ now = Date.now, onChange = () => {} } = {}) {
    let state = null, stableCount = null, candidateCount = null, candidateFrames = 0,
      events = [], intervals = [];
    const publish = () => onChange(snapshot(state, now()));
    function reset(mapName = "") {
      state = mapName ? { mapName, lastSpawnAt: null, nextAt: null, intervalMs: null } : null;
      stableCount = candidateCount = null;
      candidateFrames = 0;
      events = [];
      intervals = [];
      publish();
    }
    function observe(image, mapName, active = true) {
      const name = typeof mapName === "string" ? mapName.trim() : "";
      if (!active || !name) {
        if (state || stableCount !== null) reset(name);
        return snapshot(state, now());
      }
      if (!state || state.mapName !== name) reset(name);
      const count = countMarkers(image);
      if (count === null) return snapshot(state, now());
      if (stableCount === null) {
        stableCount = count;
        publish();
        return snapshot(state, now());
      }
      if (count <= stableCount) {
        stableCount = count;
        candidateCount = null;
        candidateFrames = 0;
        return snapshot(state, now());
      }
      if (count === candidateCount) candidateFrames++;
      else { candidateCount = count; candidateFrames = 1; }
      // A two-probe confirmation suppresses one-frame flicker and marker
      // movement. Sampling reuses the existing 2-second map probe.
      if (candidateFrames < 2) return snapshot(state, now());
      stableCount = count;
      candidateCount = null;
      candidateFrames = 0;
      const timestamp = now(), previous = events.at(-1);
      if (previous) {
        const delta = timestamp - previous;
        if (delta >= MIN_INTERVAL_MS && delta <= MAX_INTERVAL_MS) {
          const currentMedian = median(intervals);
          if (!currentMedian || delta <= currentMedian * 2.5) intervals.push(delta);
          if (intervals.length > 5) intervals.shift();
        }
      }
      events.push(timestamp);
      if (events.length > 6) events.shift();
      const intervalMs = median(intervals);
      state.lastSpawnAt = timestamp;
      state.intervalMs = intervalMs;
      state.nextAt = intervalMs ? timestamp + intervalMs : null;
      publish();
      return snapshot(state, timestamp);
    }
    return { observe, reset, snapshot: () => snapshot(state, now()) };
  }

  return { KEY, MIN_INTERVAL_MS, MAX_INTERVAL_MS, countMarkers, median, snapshot, read, label, create };
});
