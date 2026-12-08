const assert = require("node:assert/strict"),
  z = require("node:zlib"),
  fs = require("node:fs"),
  Q = require("../quickslot-ocr"),
  Items = require("../quickslots");
const fixtures = require("./quickslot-font-fixtures.json");
function resize(image, scale) {
  const width = Math.round(image.width * scale),
    height = Math.round(image.height * scale),
    data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const source =
          (Math.min(image.height - 1, Math.floor(y / scale)) * image.width +
            Math.min(image.width - 1, Math.floor(x / scale))) *
          4,
        target = (y * width + x) * 4;
      data[target] = image.data[source];
      data[target + 1] = image.data[source + 1];
      data[target + 2] = image.data[source + 2];
      data[target + 3] = 255;
    }
  return { width, height, data };
}
for (const f of fixtures) {
  const result = Q.recognize({
    ...f,
    data: z.inflateSync(Buffer.from(f.rgba, "base64")),
  });
  assert.equal(result?.count, Number(f.text), f.name);
}
for (const f of require("./quickslot-tail-fixtures.json")) {
  const image = { ...f, data: z.inflateSync(Buffer.from(f.rgba, "base64")) };
  assert.equal(
    Q.recognizeSlot(image)?.count ?? null,
    f.expectedCount,
    f.name + " must not accept a prefix",
  );
}
for (const f of require("./quickslot-gray-fallback-fixtures.json")) {
  const image = { ...f, data: z.inflateSync(Buffer.from(f.rgba, "base64")) };
  assert.equal(
    Q.recognizeSlot(image)?.count ?? null,
    f.expectedCount,
    f.name + " is recovered by the luminance-only retry",
  );
}
for (const f of require("./quickslot-red-icon-fixtures.json")) {
  const image = { ...f, data: Buffer.from(f.rgba, "base64") };
  assert.equal(
    Q.recognizeSlot(image)?.count ?? null,
    f.expectedCount,
    f.name + " suppresses overlapping red potion art before OCR",
  );
  const iconOnly = { ...image, data: new Uint8ClampedArray(image.data) };
  for (let i = 0; i < iconOnly.data.length; i += 4) {
    const r = iconOnly.data[i],
      g = iconOnly.data[i + 1],
      b = iconOnly.data[i + 2],
      chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (!(chroma > 35 && r > g * 1.12 && r > b * 1.1))
      iconOnly.data[i] = iconOnly.data[i + 1] = iconOnly.data[i + 2] = 32;
  }
  assert.equal(
    Q.recognizeSlot(iconOnly),
    null,
    f.name + " cannot become a count from red icon pixels alone",
  );
}
assert.deepEqual(
  new Set(require("../quickslot-font").map((v) => v.digit)),
  new Set("0123456789"),
);
for (const value of [0, 100, 255])
  for (const height of [12, 14, 16])
    assert.equal(
      Q.recognize({
        width: 30,
        height,
        data: new Uint8Array(30 * height * 4).fill(value),
      }),
      null,
      "A blank slot cannot become a zero count",
    );
assert.equal(
  Q.recognize({ width: 300, height: 100, data: new Uint8Array(120000) }),
  null,
);
let heldExact = 0;
for (const f of require("./quickslot-holdout-fixtures.json")) {
  const result = Q.recognize({
    ...f,
    data: z.inflateSync(Buffer.from(f.rgba, "base64")),
  });
  if (result) {
    assert.equal(
      result.count,
      Number(f.text),
      f.name + " must never accept an incorrect count",
    );
    heldExact++;
  }
}
assert.ok(
  heldExact > 0,
  "Independent quantity crops must include an exact recognition",
);
const mem = new Map(),
  storage = {
    getItem: (k) => mem.get(k) || null,
    setItem: (k, v) => mem.set(k, v),
  },
  s = Items.createStore({ storage }),
  region = { x: 0.1, y: 0.9, w: 0.02, h: 0.02 };
assert.equal(s.add("bad", { ...region, x: -0.1 }, 1000, 1000), null);
const item = s.add("HP potions", region, 1000, 1000, null, {
    potionType: "red",
  }),
  id = item.id,
  read = (n, t, confidence = 99) =>
    s.observe(id, { count: n, confidence }, t * 1000);
assert.ok(read(1000, 0));
assert.ok(read(998, 10));
assert.equal(s.rate(item, 20000), null);
read(996, 20);
read(995, 30);
assert.equal(item.used, 5);
assert.equal(s.state.totalSpent, 250);
assert.equal(s.rate(item, 30000), 600);
assert.equal(s.rate(item, 330001), null, "Potion rates use only observations in the trailing five-minute window");
assert.equal(
  read(1050, 40),
  false,
  "A large stock change needs fresh confirmation",
);
assert.equal(read(1050, 40), false, "A duplicate frame cannot confirm");
assert.ok(read(1049, 50));
assert.equal(item.used, 5, "Refills never count as negative usage");
assert.equal(item.count, 1049);
s.observe(id, null, 60000);
assert.equal(item.count, 1049);
assert.equal(item.used, 5);
read(1047, 70);
assert.equal(item.used, 7);
s.invalidate();
read(1000, 1000);
assert.equal(item.used, 7, "Do not count changes while paused or disconnected");
const seconds = item.seconds;
assert.equal(read(100, 1010), false);
read(1000, 1020);
assert.equal(item.used, 7, "An OCR spike that recovers must not become usage");
assert.equal(item.seconds, seconds + 20);
read(900, 1030);
assert.equal(
  read(899, 1025),
  false,
  "Out-of-order frames do not confirm a jump",
);
read(899, 1040);
assert.equal(item.used, 108);
assert.equal(
  s.observe(id, { count: 0 }, 1045000),
  false,
  "Missing confidence rejects",
);
assert.equal(read(0, 1050, 20), false);
assert.equal(item.count, 899);
read(0, 1060);
read(0, 1065);
assert.equal(item.count, 0);
assert.equal(item.used, 1007);
assert.equal(s.state.totalSpent, 50350);
assert.equal(s.state.spendKnown, true);
const loaded = Items.createStore({ storage });
assert.equal(loaded.state.items[0].used, 1007);
assert.equal(loaded.state.totalSpent, 50350);
assert.equal(loaded.state.items[0].at, null);
loaded.observe(
  loaded.state.items[0].id,
  { count: 500, confidence: 99 },
  2000000,
);
assert.equal(
  loaded.state.items[0].used,
  1007,
  "Reloading establishes a fresh baseline",
);
loaded.reset();
assert.equal(loaded.state.items[0].used, 0);
assert.equal(loaded.state.totalSpent, 0);
assert.equal(loaded.rate(loaded.state.items[0], 2000000), null);
for (let i = 0; i < 11; i++) s.add("item" + i, region, 1000, 1000);
assert.equal(s.add("thirteenth", region, 1000, 1000), null);

const { dom, packedFrame } = require("./test-helpers.cjs"),
  Layout = require("../quickslot-layout"),
  Icon = require("../quickslot-icon"),
  cases = require("./quickslot-layout-fixtures.json");
for (const f of cases) {
  const im = packedFrame(f),
    found = Layout.detect(im);
  assert.equal(found?.count, f.expected, f.name);
  for (const [slot, count] of Object.entries(f.expectedCounts || {})) {
    const q = found.slots[slot].quantity,
      crop = require("../hud-regions").crop(im, {
        x: q.x * im.width,
        y: q.y * im.height,
        w: q.w * im.width,
        h: q.h * im.height,
      });
    assert.equal(
      Q.recognizeSlot(crop)?.count,
      count,
      f.name + " complete automatic quantity in slot " + slot,
    );
  }
  for (const slot of f.unreadableSlots || []) {
    const q = found.slots[slot].quantity,
      crop = require("../hud-regions").crop(im, {
        x: q.x * im.width,
        y: q.y * im.height,
        w: q.w * im.width,
        h: q.h * im.height,
      });
    assert.equal(
      Q.recognizeSlot(crop),
      null,
      "Skill/empty tile must not invent quantity: " + f.name + " " + slot,
    );
  }
  assert.equal(found.cols, 4);
  assert.equal(found.slots.length, f.expected);
  assert.equal(
    Layout.detect(im, found)?.count,
    f.expected,
    "Cached control anchoring must retain the real layout",
  );
  const blank = packedFrame({
    ...f,
    patches: f.patches.filter((p) => p.role === "controls"),
  });
  assert.equal(
    Layout.detect(blank),
    null,
    "Controls alone do not imply a slot layout",
  );
}
const emptySample = cases.find((f) => f.name === "native-8-0"),
  emptyImage = packedFrame(emptySample),
  emptyLayout = Layout.detect(emptyImage);
assert.ok(emptyLayout);
for (const slot of [5, 6])
  assert.equal(
    Icon.clearlyEmpty(emptyImage, emptyLayout.slots[slot].box),
    true,
    "A genuinely blank native quickslot is recognized",
  );
for (const slot of [0, 1, 2, 3, 4, 7])
  assert.equal(
    Icon.clearlyEmpty(emptyImage, emptyLayout.slots[slot].box),
    false,
    "An item or skill icon is never mistaken for an empty slot",
  );
function potionIcon(color) {
  const width = 48, height = 48,
    data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < data.length; p += 4) data.set([72, 76, 82, 255], p);
  for (let y = 8; y < 38; y++)
    for (let x = 9; x < 39; x++) {
      const p = (y * width + x) * 4;
      data[p] = color[0];
      data[p + 1] = color[1];
      data[p + 2] = color[2];
      data[p + 3] = 255;
    }
  return { width, height, data };
}
for (const [color, expected] of [
  [[220, 45, 45], "red"],
  [[230, 135, 25], "orange"],
  [[230, 210, 25], "lemon"],
  [[40, 110, 225], "blue"],
  [[100, 55, 30], "meat"],
]) assert.equal(Icon.classifyPotionType(potionIcon(color), { x: 0, y: 0, w: 48, h: 48 }), expected);
assert.equal(Icon.classifyPotionType(potionIcon([220, 220, 220]), { x: 0, y: 0, w: 48, h: 48 }), null,
  "White and low-saturation icons are left for manual review");
assert.equal(Icon.classifyPotionType(potionIcon([150, 40, 170]), { x: 0, y: 0, w: 48, h: 48 }), null,
  "Unmapped icon colors are never guessed");
const mixedPotion = potionIcon([220, 45, 45]);
for (let y = 8; y < 38; y++)
  for (let x = 24; x < 39; x++) {
    const p = (y * mixedPotion.width + x) * 4;
    mixedPotion.data.set([230, 135, 25, 255], p);
  }
assert.equal(Icon.classifyPotionType(mixedPotion, { x: 0, y: 0, w: 48, h: 48 }), null,
  "Mixed red and orange icons require review");
const ref = cases.find((f) => f.expected === 12),
  refImage = packedFrame(ref),
  refLayout = Layout.detect(refImage),
  covered = { ...refImage, data: new Uint8ClampedArray(refImage.data) };
for (
  let y = Math.max(0, Math.floor(refLayout.box.y) - 5);
  y < refLayout.box.y + refLayout.box.h / 3;
  y++
)
  for (
    let x = Math.max(0, Math.floor(refLayout.box.x) - 5);
    x < refLayout.box.x + refLayout.box.w + 5;
    x++
  ) {
    const p = (y * covered.width + x) * 4;
    covered.data[p] = covered.data[p + 1] = covered.data[p + 2] = 0;
  }
assert.equal(
  Layout.detect(covered),
  null,
  "A covered third row must not silently become an eight-slot layout",
);
for (const f of [cases[10], ref])
  for (const scale of [0.75, 1.25, 2]) {
    const scaled = resize(packedFrame(f), scale),
      scaledLayout = Layout.detect(scaled);
    assert.equal(
      scaledLayout?.count,
      f.expected,
      "Scaled actual HUD preserves row count",
    );
  }
const freshQuantity = cases.find((f) => f.name === "fresh-quantity-0"),
  freshScaleTwo = resize(packedFrame(freshQuantity), 2),
  freshScaleTwoLayout = Layout.detect(freshScaleTwo),
  HudRegions = require("../hud-regions");
for (const [slot, count] of Object.entries(freshQuantity.expectedCounts)) {
  const q = freshScaleTwoLayout.slots[slot].quantity,
    crop = HudRegions.crop(freshScaleTwo, {
      x: q.x * freshScaleTwo.width,
      y: q.y * freshScaleTwo.height,
      w: q.w * freshScaleTwo.width,
      h: q.h * freshScaleTwo.height,
    });
  assert.equal(
    Q.recognizeSlot(crop)?.count,
    count,
    "2x HUD scale reads the full potion count in slot " + slot,
  );
}
for (const slot of freshQuantity.unreadableSlots) {
  const q = freshScaleTwoLayout.slots[slot].quantity,
    crop = HudRegions.crop(freshScaleTwo, {
      x: q.x * freshScaleTwo.width,
      y: q.y * freshScaleTwo.height,
      w: q.w * freshScaleTwo.width,
      h: q.h * freshScaleTwo.height,
    });
  assert.equal(
    Q.recognizeSlot(crop),
    null,
    "2x HUD scale does not invent a count for an unreadable slot " + slot,
  );
}
const eight = packedFrame(cases.find((f) => f.name === "native-8-10")),
  twelve = packedFrame(cases.find((f) => f.expected === 12)),
  frame = (im) => ({ width: im.width, height: im.height, _pixels: im }),
  readinessLayout = Layout.detect(eight),
  d = dom(),
  capture = { stream: {} },
  ui = Items.mount({ ...d, storage, getCapture: () => capture });
function faStateFrame(color) {
  const image = { ...eight, data: new Uint8ClampedArray(eight.data) },
    box = readinessLayout.slots[0].box,
    x0 = Math.floor(box.x + box.w * 0.16),
    x1 = Math.ceil(box.x + box.w * 0.84),
    y0 = Math.floor(box.y + box.h * 0.18),
    y1 = Math.ceil(box.y + box.h * 0.70);
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const p = (y * image.width + x) * 4;
      image.data[p] = color[0];
      image.data[p + 1] = color[1];
      image.data[p + 2] = color[2];
      image.data[p + 3] = 255;
    }
  return image;
}
const notReadyEight = faStateFrame([210, 35, 35]),
  readyEight = faStateFrame([230, 230, 230]),
  ambiguousEight = faStateFrame([25, 25, 25]);
assert.equal(Items.classifyFaReadiness(notReadyEight, readinessLayout.slots[0].box), "not-ready");
assert.equal(Items.classifyFaReadiness(readyEight, readinessLayout.slots[0].box), "ready");
assert.equal(Items.classifyFaReadiness(ambiguousEight, readinessLayout.slots[0].box), null);
function faTransitionFrame(whiteEvery, redEvery) {
  const image = { ...eight, data: new Uint8ClampedArray(eight.data) },
    box = readinessLayout.slots[0].box,
    x0 = Math.floor(box.x + box.w * 0.16),
    x1 = Math.ceil(box.x + box.w * 0.84),
    y0 = Math.floor(box.y + box.h * 0.18),
    y1 = Math.ceil(box.y + box.h * 0.70);
  let pixel = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++, pixel++) {
      const p = (y * image.width + x) * 4,
        state = pixel % 10;
      if (state < whiteEvery) image.data.set([230, 230, 230, 255], p);
      else if (state < whiteEvery + redEvery) image.data.set([210, 35, 35, 255], p);
      else image.data.set([25, 25, 25, 255], p);
    }
  return image;
}
assert.equal(
  Items.classifyFaReadiness(faTransitionFrame(3, 2), readinessLayout.slots[0].box),
  "ready",
  "A clear early white signal triggers before all residual red pixels disappear",
);
assert.equal(
  Items.classifyFaReadiness(faTransitionFrame(1, 7), readinessLayout.slots[0].box),
  "not-ready",
  "Red remains authoritative when only a small white glint appears",
);
for (const [source, expected] of [[notReadyEight, "not-ready"], [readyEight, "ready"]]) {
  const noisy = { ...source, data: new Uint8ClampedArray(source.data) },
    box = readinessLayout.slots[0].box,
    x0 = Math.floor(box.x + box.w * 0.16),
    x1 = Math.ceil(box.x + box.w * 0.84),
    y0 = Math.floor(box.y + box.h * 0.18),
    y1 = Math.ceil(box.y + box.h * 0.70);
  // Ignore a fifth of the icon pixels to model animation and overlapping skill art.
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++)
      if ((x + 3 * y) % 5 === 0) {
        const p = (y * noisy.width + x) * 4;
        noisy.data[p] = 35;
        noisy.data[p + 1] = 90;
        noisy.data[p + 2] = 170;
      }
  assert.equal(Items.classifyFaReadiness(noisy, box), expected, "Dense pixel voting tolerates localized animated pixels");
}
(async () => {
  await ui.process(frame(eight), 1000);
  assert.equal(ui.layout.count, 8);
  assert.equal(
    ui.store.state.enabled,
    false,
    "Detection does not opt users into count tracking",
  );
  assert.ok(ui.assignSlot(1, "red"));
  assert.ok(ui.assignSlot(2, "mana"));
  assert.equal(ui.store.state.items.length, 2);
  await ui.process(frame(eight), 11000);
  assert.equal(
    ui.store.state.items.find((i) => i.slot === 1).count,
    66,
    "Automatic region excludes the bone graphic that resembles an extra 6",
  );
  assert.equal(ui.store.state.items.find((i) => i.slot === 2).count, 305);
  const eightStore = ui.store;
  await ui.process(frame(twelve), 21000);
  assert.equal(ui.layout.count, 12);
  assert.notEqual(ui.store, eightStore, "A different layout gets its own saved assignments");
  assert.equal(eightStore.state.items.length, 2, "Eight-slot assignments stay with that layout");
  assert.ok(ui.store.state.items.every((item) => item.slot < 12));
  assert.ok(ui.assignSlot(11, "other"));
  assert.equal(ui.assignSlot(12, "red"), false);
  await ui.process(frame(eight), 31000);
  assert.equal(
    ui.store.state.items.find((i) => i.slot === 1).potionType,
    "red",
    "Eight-slot choices survive a layout switch",
  );
  assert.equal(
    ui.store.state.items.find((i) => i.slot === 1).used,
    0,
    "Do not count the period spent in the other layout",
  );
  const blank = packedFrame({ ...cases[10], patches: [] });
  await ui.process(frame(blank), 41000);
  assert.equal(ui.layout, null);
  assert.equal(ui.store.state.items.find((item) => item.slot === 1).count, 66);
  ui.resetSession();
  assert.equal(ui.store.state.items.find((item) => item.slot === 1).used, 0);
  ui.dispose();
  const faValues = new Map(),
    faDom = dom(),
    faSounds = [],
    faValuesStorage = {
      getItem: (key) => faValues.get(key) || null,
      setItem: (key, value) => faValues.set(key, value),
    };
  faDom.window.AudioContext = class {
    state = "suspended";
    currentTime = 0;
    destination = {};
    resume() { this.state = "running"; return Promise.resolve(); }
    createOscillator() {
      return {
        frequency: { setValueAtTime() {} },
        connect() {},
        start() { faSounds.push("ready"); },
        stop() {},
      };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
    }
  };
  const faUi = Items.mount({ ...faDom, storage: faValuesStorage, getCapture: () => capture });
  await faUi.process(frame(eight), 1000);
  assert.equal(faUi.configureFaSlot(0), true);
  assert.equal(faDom.node("#faAlertSound").checked, true, "Sound notifications default to enabled");
  assert.equal(faUi.sampleFaImage(notReadyEight, 2000), true);
  assert.equal(faUi.faAlert.phase, "not-ready", "First scan detects the red not-ready appearance automatically");
  assert.ok(faValues.get("maple-track-fa-ready-alert-v1"));
  assert.equal(faUi.sampleFaImage(readyEight, 12000), true);
  assert.equal(faUi.faAlert.phase, "ready");
  assert.equal(faUi.faAlert.alerted, true, "The first classified ready frame triggers the alert without manual calibration");
  assert.equal(faUi.sampleFaImage(readyEight, 12100), false, "Repeated ready frames do not replay a transition");
  assert.equal(faSounds.length, 1, "The ready transition plays one sound after audio unlock");
  assert.equal(faDom.timers.some((timer) => timer.ms === 900), false,
    "Sound is a one-time alert, not a repeating pulse");
  assert.equal(faUi.sampleFaImage(notReadyEight, 12200), true, "Using FA ends the ready state");
  assert.equal(faUi.sampleFaImage(readyEight, 12300), true, "The next ready transition alerts again");
  assert.equal(faSounds.length, 2, "A fresh ready transition plays one new sound");
  faDom.node("#faAlertSound").checked = false;
  faDom.events.get("#faAlertSound:change")?.();
  assert.equal(faValues.get("maple-track-fa-ready-sound-v1"), "false");
  const soundPreferenceDom = dom(),
    soundPreferenceUi = Items.mount({
      ...soundPreferenceDom,
      storage: faValuesStorage,
      getCapture: () => capture,
    });
  assert.equal(soundPreferenceDom.node("#faAlertSound").checked, false, "The saved sound preference is restored on mount");
  soundPreferenceDom.node("#faAlertSound").checked = true;
  soundPreferenceDom.events.get("#faAlertSound:change")?.();
  assert.equal(faValues.get("maple-track-fa-ready-sound-v1"), "true");
  soundPreferenceUi.dispose();
  assert.equal(faDom.node("#faVisualTint").checked, true, "White FA-ready tint is enabled by default");
  faDom.node("#faVisualTint").checked = false;
  faDom.events.get("#faVisualTint:change")?.();
  assert.equal(faValues.get("maple-track-fa-ready-visual-tint-v1"), "false");
  faUi.dispose();
  const persistedFaKey = "maple-track-fa-ready-alert-v1",
    persistedFaDom = dom(),
    persistedFaSounds = [],
    persistedFaValues = new Map([
      [persistedFaKey, JSON.stringify({
        kind: "4x2",
        slot: 0,
        phase: "not-ready",
        alerted: false,
        readyStreak: 0,
        notReadyStreak: 0,
        lastSampleAt: null,
      })],
    ]);
  let faGestureActivated = false,
    faResumeCalls = 0;
  persistedFaDom.window.AudioContext = class {
    state = "suspended";
    currentTime = 0;
    destination = {};
    resume() {
      faResumeCalls++;
      if (!faGestureActivated) return Promise.reject(new Error("Audio gesture required"));
      this.state = "running";
      return Promise.resolve();
    }
    createOscillator() {
      return {
        frequency: { setValueAtTime() {} },
        connect() {},
        start() { persistedFaSounds.push("ready"); },
        stop() {},
      };
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
    }
  };
  const persistedFaUi = Items.mount({
    ...persistedFaDom,
    storage: {
      getItem: (key) => persistedFaValues.get(key) || null,
      setItem: (key, value) => persistedFaValues.set(key, value),
    },
    getCapture: () => capture,
  });
  await persistedFaUi.process(frame(eight), 1000);
  assert.equal(typeof persistedFaDom.events.get("window:pointerdown"), "function");
  assert.equal(persistedFaUi.sampleFaImage(readyEight, 12000), true);
  assert.equal(persistedFaUi.sampleFaImage(readyEight, 12100), false);
  assert.equal(persistedFaSounds.length, 0, "A locked browser queues the ready alert instead of dropping it");
  assert.equal(persistedFaUi.sampleFaImage(notReadyEight, 12200), true,
    "A queued alert survives a quick return to cooldown");
  assert.equal(persistedFaDom.node("#faAlertSound").checked, true);
  faGestureActivated = true;
  const activation = persistedFaDom.events.get("window:pointerdown");
  assert.equal(typeof activation, "function");
  activation();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(faResumeCalls >= 2, "Audio is retried after a user gesture");
  assert.equal(persistedFaSounds.length, 1, "The first ordinary user interaction unlocks and plays a queued FA alert");
  persistedFaUi.dispose();
  const probePixels = { ...notReadyEight, data: new Uint8ClampedArray(notReadyEight.data) },
    probeDom = dom(probePixels),
    probeVideo = probeDom.node("#sharePreview"),
    probeUi = Items.mount({
      ...probeDom,
      video: probeVideo,
      storage: { getItem: () => null, setItem() {} },
      getCapture: () => capture,
    });
  Object.assign(probeVideo, {
    readyState: 2,
    videoWidth: eight.width,
    videoHeight: eight.height,
  });
  await probeUi.process(frame(eight), 1000);
  assert.equal(probeUi.configureFaSlot(0), true);
  assert.equal(probeUi.sampleFaFrame(2000), true, "FA probe reads the selected slot crop");
  for (let i = 1; i <= 5; i++) {
    probeVideo.currentTime = i;
    probeUi.sampleFaFrame(2000 + i * 50);
  }
  assert.equal(probeDom.node("#faScanRate").textContent, "FA scan: 20.0 fps", "Displayed FPS uses distinct delivered frames");
  probePixels.data.set(readyEight.data);
  probeVideo.currentTime = 6;
  assert.equal(probeUi.sampleFaFrame(2300), true);
  assert.equal(probeUi.sampleFaFrame(23050), false, "The same video frame is never sampled twice");
  assert.equal(probeUi.faAlert.alerted, true, "the first ready slot-only crop triggers the alert");
  probeUi.dispose();
  const autoDom = dom(),
    autoStorage = new Map(),
    autoUi = Items.mount({
      ...autoDom,
      storage: {
        getItem: (key) => autoStorage.get(key) || null,
        setItem: (key, value) => autoStorage.set(key, value),
      },
      getCapture: () => capture,
    });
  await autoUi.process(frame(eight), 1000);
  autoUi.assignSlot(2, "");
  assert.equal(autoUi.startFaAutoDetect(), true);
  assert.equal(autoUi.faAutoDetect, true);
  assert.equal(autoStorage.get("maple-track-fa-auto-detect-v1"), "true");
  function autoFaFrame(slotIndex, color) {
    const image = { ...eight, data: new Uint8ClampedArray(eight.data) };
    for (const slot of readinessLayout.slots) {
      const box = slot.box,
        x0 = Math.floor(box.x + box.w * 0.16),
        x1 = Math.ceil(box.x + box.w * 0.84),
        y0 = Math.floor(box.y + box.h * 0.18),
        y1 = Math.ceil(box.y + box.h * 0.70),
        paint = slot.index === slotIndex ? color : [20, 20, 20];
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const p = (y * image.width + x) * 4;
          const animatedDetail = slot.index === slotIndex && color[0] > 220 && (x + y) % 10 === 0;
          image.data[p] = animatedDetail ? 30 : paint[0];
          image.data[p + 1] = animatedDetail ? 100 : paint[1];
          image.data[p + 2] = animatedDetail ? 190 : paint[2];
          image.data[p + 3] = 255;
        }
    }
    return image;
  }
  const autoRed = autoFaFrame(2, [210, 35, 35]),
    autoWhite = autoFaFrame(2, [230, 230, 230]);
  for (let i = 0; i < 3; i++) autoUi.sampleFaImage(autoRed, 2000 + i * 50);
  assert.equal(autoUi.faAlert, null, "Auto-detection waits for a ready transition after a confirmed cooldown state");
  for (let i = 0; i < 3; i++) autoUi.sampleFaImage(autoWhite, 2200 + i * 50);
  assert.equal(autoUi.faAutoDetect, false, "Auto-detection stops scanning after a unique match");
  assert.equal(autoUi.faAlert?.slot, 2, "The matching quickslot is selected automatically");
  assert.equal(autoUi.faAlert?.phase, "ready");
  assert.equal(autoUi.faAlert?.alerted, true);
  assert.equal(autoStorage.get("maple-track-fa-auto-detect-v1"), "false");
  assert.match(autoDom.node("#faAutoStatus").textContent, /Slot 3/);
  autoUi.dispose();
  const autoPotionDom = dom(),
    autoPotionUi = Items.mount({
      ...autoPotionDom,
      storage: { getItem: () => null, setItem() {} },
      getCapture: () => capture,
    });
  await autoPotionUi.process(frame(eight), 1000);
  assert.equal(autoPotionUi.store.state.items.find((item) => item.slot === 2)?.potionType, "lemon",
    "Every scan automatically recognizes known potion icons with a readable stack count");
  assert.equal(autoPotionUi.store.state.enabled, false,
    "Automatic recognition does not enable usage tracking without the checkbox");
  function autoPotionFrame(assignments) {
    const image = { ...eight, data: new Uint8ClampedArray(eight.data) };
    for (const slot of readinessLayout.slots) {
      const box = slot.box,
        x0 = Math.floor(box.x + box.w * 0.10),
        x1 = Math.ceil(box.x + box.w * 0.90),
        y0 = Math.floor(box.y + box.h * 0.18),
        y1 = Math.ceil(box.y + box.h * 0.58),
        color = assignments[slot.index] || [230, 230, 225];
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const p = (y * image.width + x) * 4;
          image.data[p] = color[0];
          image.data[p + 1] = color[1];
          image.data[p + 2] = color[2];
          image.data[p + 3] = 255;
        }
    }
    return image;
  }
  await autoPotionUi.process(frame(autoPotionFrame({
    1: [220, 45, 45],
    2: [40, 110, 225],
    3: [150, 40, 170],
  })), 2000);
  assert.equal(autoPotionUi.store.state.items.find((item) => item.slot === 1)?.potionType, "red");
  assert.equal(autoPotionUi.store.state.items.find((item) => item.slot === 2)?.potionType, "lemon",
    "Auto-detection preserves an existing assignment when the icon changes");
  assert.equal(autoPotionUi.store.state.items.some((item) => item.slot === 3), false,
    "Unknown colors stay unassigned for review");
  assert.equal(autoPotionUi.store.state.enabled, false, "Auto-detection does not enable potion count tracking without the checkbox");
  await autoPotionUi.process(frame(autoPotionFrame({
    1: [220, 45, 45],
    2: [40, 110, 225],
    3: [220, 45, 45],
  })), 3000);
  assert.equal(autoPotionUi.store.state.items.find((item) => item.slot === 3)?.potionType, "red",
    "A later scan identifies a newly filled slot");
  autoPotionUi.assignSlot(1, "orange");
  autoPotionUi.autoDetectPotionTypes(autoPotionFrame({ 1: [220, 45, 45], 2: [40, 110, 225], 3: [220, 45, 45] }));
  assert.equal(autoPotionUi.store.state.items.find((item) => item.slot === 1).potionType, "orange",
    "Auto-detection never overwrites a manual assignment");
  autoPotionUi.dispose();
  const a = Items.createStore({ storage, key: "profile-a" }),
    b = Items.createStore({ storage, key: "profile-b" });
  a.add("A", region, 1000, 1000, null, { slot: 0, potionType: "red" });
  assert.equal(b.state.items.length, 0);
  assert.equal(
    Items.createStore({ storage, key: "profile-a" }).state.items[0].potionType,
    "red",
    "Persist potion type and position independently for each profile",
  );
  const d2 = dom();
  let active,
    hold = true,
    slotJobs = 0;
  d2.window.location = { href: "https://example.test/tracker/" };
  d2.window.setTimeout = () => 1;
  d2.window.clearTimeout = () => {};
  d2.window.Worker = class {
    constructor(url) {
      active = this;
      this.url = url;
    }
    postMessage(m) {
      if (m.kind === "slot") slotJobs++;
      if (!hold)
        queueMicrotask(() => {
          const result =
            m.kind === "layout"
              ? Layout.scan({ ...m.geometry, patch: m.image })
              : Q.recognizeSlot(m.image);
          this.onmessage?.({ data: { id: m.id, result } });
        });
    }
    terminate() {
      this.stopped = true;
    }
  };
  const ui2 = Items.mount({
    ...d2,
    storage: { getItem: () => null, setItem() {} },
    getCapture: () => capture,
  });
  const pending = ui2.process(frame(eight), 1000);
  assert.match(active.url.href, /tracker\/quickslot-worker.js\?v=11$/);
  ui2.invalidate();
  await pending;
  assert.equal(active.stopped, true);
  assert.equal(
    ui2.layout,
    null,
    "A cancelled layout read must not update the UI",
  );
  hold = false;
  await ui2.process(frame(eight), 2000);
  ui2.assignSlot(1, "red");
  await ui2.process(frame(eight), 12000);
  assert.equal(ui2.store.state.items.find((item) => item.slot === 1).count, 66);
  const before = slotJobs;
  await ui2.process(frame(eight), 22000);
  assert.equal(slotJobs, before, "Unchanged quantities reuse their result");
  ui2.dispose();
  assert.equal(active.stopped, true);
  const { createContext, runInContext } = require("node:vm"),
    messages = [],
    scope = {
      self: { postMessage: (m) => messages.push(m) },
      importScripts: (...files) => {
        for (const file of files)
          runInContext(fs.readFileSync(file.split("?")[0], "utf8"), ctx);
      },
      Uint8Array,
      Uint8ClampedArray,
      Float32Array,
      Map,
      Set,
      Math,
      Number,
    };
  scope.globalThis = scope;
  const ctx = createContext(scope);
  runInContext(fs.readFileSync("quickslot-worker.js", "utf8"), ctx);
  const p = Layout.prepare(twelve),
    { patch, ...geometry } = p;
  scope.self.onmessage({
    data: { id: 8, kind: "layout", image: patch, geometry },
  });
  assert.equal(
    messages[0].result.count,
    12,
    "The actual worker entry point detects the real 12-slot reference",
  );
  const sequence = require("./quickslot-sequence-fixtures.json"),
    rejected = [],
    smallUI = Items.mount({
      ...dom(),
      storage: { getItem: () => null, setItem() {} },
      getCapture: () => capture,
      onRejectedFrame: (...args) => rejected.push(args),
    });
  await smallUI.process(
    frame(packedFrame(sequence[0])),
    sequence[0].timestamp - 10000,
  );
  for (const slot of [1, 2, 3, 5, 7])
    smallUI.assignSlot(slot, slot === 2 ? "mana" : "hp");
  for (const f of sequence) {
    const source = frame(packedFrame(f));
    await smallUI.process(source, f.timestamp);
    for (const [slot, count] of Object.entries(f.expectedCounts))
      assert.equal(
        smallUI.store.state.items.find((i) => i.slot === Number(slot)).count,
        count,
        "Native declining quantity " + f.name + " slot " + slot,
      );
  }
  const hp = smallUI.store.state.items.find((i) => i.slot === 1),
    mp = smallUI.store.state.items.find((i) => i.slot === 2);
  assert.equal(hp.used, 1);
  assert.equal(mp.used, 2);
  assert.ok(Math.abs(smallUI.store.rate(hp, sequence.at(-1).timestamp) - 90) < 0.02);
  assert.ok(Math.abs(smallUI.store.rate(mp, sequence.at(-1).timestamp) - 180) < 0.02);
  assert.equal(
    rejected.length,
    0,
    "Successful count reads do not request downloads",
  );
  smallUI.assignSlot(0, "other");
  smallUI.assignSlot(6, "other");
  const failedFrame = frame(packedFrame(sequence[3])),
    t = sequence[3].timestamp + 10000;
  await smallUI.process(failedFrame, t);
  assert.equal(
    rejected.length,
    1,
    "Multiple unreadable assigned slots request one actual frame",
  );
  assert.equal(rejected[0][0], failedFrame);
  assert.equal(rejected[0][1], t);
  assert.equal(rejected[0][2], "quickslot-unreadable-s1-7");
  assert.equal(rejected[0][3](), false);
  await smallUI.process(failedFrame, t + 10000, () => true);
  assert.equal(rejected.length, 1, "Cancelled reads cannot request downloads");
  smallUI.store.enable(false);
  await smallUI.process(failedFrame, t + 20000);
  assert.equal(
    rejected.length,
    1,
    "Disabled potion tracking cannot request downloads",
  );
  smallUI.dispose();
  const fresh = cases.filter((f) => f.name.startsWith("fresh-quantity-")),
    freshUI = Items.mount({
      ...dom(),
      storage: { getItem: () => null, setItem() {} },
      getCapture: () => capture,
    });
  await freshUI.process(
    frame(packedFrame(fresh[0])),
    fresh[0].timestamp - 10000,
  );
  freshUI.assignSlot(1, "hp");
  freshUI.assignSlot(2, "mp");
  for (const f of fresh)
    await freshUI.process(frame(packedFrame(f)), f.timestamp);
  assert.equal(freshUI.store.state.items.find((item) => item.slot === 1).count, 160);
  assert.equal(freshUI.store.state.items.find((item) => item.slot === 1).used, 3);
  assert.equal(freshUI.store.state.items.find((item) => item.slot === 2).count, 323);
  assert.equal(freshUI.store.state.items.find((item) => item.slot === 2).used, 0);
  freshUI.dispose();
  const emptyUI = Items.mount({
    ...dom(),
    storage: { getItem: () => null, setItem() {} },
    getCapture: () => capture,
  });
  await emptyUI.process(frame(emptyImage), 1000);
  emptyUI.assignSlot(5, "hp");
  emptyUI.store.enable(false);
  await emptyUI.process(frame(emptyImage), 11000);
  assert.equal(emptyUI.store.state.items.length, 1, "One blank capture is not enough to clear");
  await emptyUI.process(frame(emptyImage), 21000);
  assert.equal(emptyUI.store.state.items.length, 0, "Two blank captures clear a tracked slot");
  emptyUI.assignSlot(1, "hp");
  emptyUI.store.enable(false);
  await emptyUI.process(frame(emptyImage), 31000);
  await emptyUI.process(frame(emptyImage), 41000);
  assert.equal(
    emptyUI.store.state.items[0]?.slot,
    1,
    "A visible potion icon keeps its assignment",
  );
  emptyUI.dispose();
  const smallImage = packedFrame(sequence[0]),
    sl = Layout.detect(smallImage).slots[2].quantity,
    smallCrop = require("../hud-regions").crop(smallImage, {
      x: sl.x * smallImage.width,
      y: sl.y * smallImage.height,
      w: sl.w * smallImage.width,
      h: sl.h * smallImage.height,
    });
  scope.self.onmessage({ data: { id: 9, kind: "slot", image: smallCrop } });
  assert.equal(
    messages[1].result.count,
    232,
    "Actual worker imports the small-font decoder",
  );
  console.log(
    "Quickslots: real 8/12-slot HUDs, automatic FA red/white readiness detection and transitions, empty-icon clearing, quantity tracking, potion assignments, refills, cancellation, worker imports and cached counts passed.",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
