const assert = require("node:assert/strict"),
  Capture = require("../capture"),
  S = require("../session"),
  L = require("../level-ocr"),
  App = require("../app"),
  { dom } = require("./test-helpers.cjs");
function fixture(
  getDisplayMedia,
  { pickupTrackingEnabled = false, onNewSession = () => {} } = {},
) {
  const d = dom(),
    session = S.create({ levelOcr: L });
  session.state.samples = [{ exp: 123 }];
  const video = d.node("#sharePreview");
  Object.assign(video, {
    readyState: 2,
    videoWidth: 800,
    videoHeight: 600,
    currentTime: 1,
  });
  let captured = 0,
    status,
    faSamples = 0,
    processedItems = 0,
    intervals = [],
    cleared = [],
    dropImageDraws = [];
  const probePixels = {
    width: 400,
    height: 300,
    data: new Uint8ClampedArray(400 * 300 * 4),
  };
  for (let i = 0; i < probePixels.data.length; i += 4) {
    probePixels.data[i] = 40;
    probePixels.data[i + 1] = 90;
    probePixels.data[i + 2] = 170;
    probePixels.data[i + 3] = 255;
  }
  const makeCanvas = () => {
    let width = 0, height = 0;
    return {
      set width(value) { width = value; },
      get width() { return width; },
      set height(value) { height = value; },
      get height() { return height; },
      getContext: () => ({
        drawImage(...args) { dropImageDraws.push(args); },
        getImageData: () => width === probePixels.width && height === probePixels.height
          ? probePixels
          : {
              width,
              height,
              data: new Uint8ClampedArray(width * height * 4).fill(127),
            },
      }),
    };
  };
  d.document.createElement = (kind) => kind === "canvas" ? makeCanvas() : d.document.querySelector(kind);
  const mapProbeReads = [], mobProbeReads = [], dropReads = [], reader = {
    read: async (frame, timestamp, options) => {
      mapProbeReads.push(options);
      return { accepted: true };
    },
    observeMapProbe() { return ++probeCount === 2; },
    observeMobSpawnProbe(image) { mobProbeReads.push(image); },
    resetMapProbe() {},
    observeDropProbe() {
      return ++dropProbeCount === 1 ? [{ y: 14, height: 7 }] : [];
    },
    readDropNotice(image, timestamp) { dropReads.push({ image, timestamp }); },
    resetDropProbe() {},
  };
  let probeCount = 0, dropProbeCount = 0;
  const c = Capture.create({
    navigator: { mediaDevices: { getDisplayMedia } },
    video,
    document: d.document,
    session,
    recognition: {
      reset() {},
      decodeFrame() {
        captured++;
      },
    },
    reader,
    pickupTrackingEnabled,
    onNewSession,
    onFrame: async () => { processedItems++; },
    onFaFrame: () => { faSamples++; },
    view: {
      update() {},
      status(kind, text) {
        status = { kind, text };
      },
      isAutomatic: () => true,
      captureError(stage, error) {
        throw error;
      },
    },
    debugTools: {},
    timers: {
      setTimeout: (fn) => fn(),
      setInterval(fn, ms) {
        intervals.push({ fn, ms });
        return intervals.length;
      },
      clearInterval(id) {
        cleared.push(id);
      },
    },
  });
  return {
    ...d,
    c,
    session,
    video,
    get status() {
      return status;
    },
    get intervals() {
      return intervals;
    },
    get mapProbeReads() {
      return mapProbeReads;
    },
    get mobProbeReads() {
      return mobProbeReads;
    },
    get dropReads() {
      return dropReads;
    },
    get dropImageDraws() {
      return dropImageDraws;
    },
    get processedItems() {
      return processedItems;
    },
    get faSamples() {
      return faSamples;
    },
    get captured() {
      return captured;
    },
    get cleared() {
      return cleared;
    },
  };
}
(async () => {
  let stopped = 0,
    ended;
  const constraintRequests = [],
    track = {
      stop() {
        stopped++;
      },
      applyConstraints(constraints) {
        constraintRequests.push(constraints);
        return Promise.resolve();
      },
      addEventListener(event, fn) {
        assert.equal(event, "ended");
        ended = fn;
      },
    },
    stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const f = fixture(async (options) => {
    assert.equal(options.audio, false);
    assert.equal(options.video.displaySurface, "window");
    assert.deepEqual(options.video.frameRate, { ideal: 10, max: 30 }, "Normal tracking requests 10fps for mob-spawn sampling");
    return stream;
  });
  await f.c.connect();
  assert.equal(f.session.state.running, true);
  assert.equal(f.session.state.endAt, null);
  assert.deepEqual(f.intervals.map(({ ms }) => ms), [10000, 2000, 100]);
  assert.equal(f.captured, 1);
  assert.deepEqual(f.mapProbeReads[0], { report: false, forceMap: false });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  await flush();
  assert.equal(f.processedItems, 1, "the regular full scan continues quickslot reads");
  f.intervals[2].fn();
  await flush();
  assert.equal(f.mobProbeReads.length, 1, "Mob spawn detection samples on its dedicated 10Hz timer");
  assert.deepEqual([f.mobProbeReads[0].width, f.mobProbeReads[0].height], [88, 63], "The sampler reads only a half-scale minimap crop");
  assert.equal(f.captured, 1, "Frequent marker probes do not trigger full OCR");
  f.video.currentTime += 0.1;
  f.intervals[2].fn();
  await flush();
  assert.equal(f.mobProbeReads.length, 2, "The next presented frame is sampled independently");
  assert.equal(f.captured, 1);
  f.intervals[1].fn();
  await flush();
  f.intervals[1].fn();
  await flush();
  assert.equal(f.mobProbeReads.length, 2, "The slower map-title probe does not duplicate marker scans");
  await flush();
  assert.equal(f.captured, 2, "a stable map-header change requests one full-resolution read");
  assert.deepEqual(f.mapProbeReads[1], { report: false, forceMap: true });
  assert.equal(f.processedItems, 1, "a map-change read skips unrelated quickslot OCR");
  assert.equal(f.dropReads.length, 0, "paused pickup tracking never schedules pickup OCR");
  f.c.setFaTracking(true);
  assert.deepEqual(constraintRequests.at(-1), { frameRate: { ideal: 20, max: 30 } }, "FA tracking boosts capture to 20fps");
  assert.equal(f.intervals[3].ms, 50, "FA fallback samples at 20Hz");
  f.intervals[3].fn();
  assert.equal(f.faSamples, 1, "the high-rate timer invokes only the FA sampler");
  f.c.setFaTracking(false);
  assert.deepEqual(constraintRequests.at(-1), { frameRate: { ideal: 10, max: 30 } }, "Disabling FA restores 10fps marker capture");
  f.intervals[1].fn();
  await flush();
  assert.equal(f.captured, 2, "the probe does not continuously request OCR after a change");
  assert.equal(f.c.stream, stream);
  ended();
  assert.equal(stopped, 1);
  assert.equal(f.c.stream, null);
  assert.equal(f.session.state.samples[0].exp, 123);
  assert.ok(Number.isFinite(f.session.state.endAt), "stopping sharing records the session end time");
  assert.deepEqual(
    f.cleared.filter((id) => id !== null),
    [4, 1, 2, 3],
    "stop clears the active scan timers",
  );
  let nextVideoFrame, videoFrameId = 0;
  const presentedFrameCallbacks = [];
  const frameDriven = fixture(async () => stream);
  frameDriven.video.requestVideoFrameCallback = (callback) => {
    nextVideoFrame = callback;
    presentedFrameCallbacks.push(callback);
    return ++videoFrameId;
  };
  frameDriven.video.cancelVideoFrameCallback = (id) => {
    if (id === videoFrameId) nextVideoFrame = null;
  };
  await frameDriven.c.connect();
  frameDriven.c.setFaTracking(true);
  assert.equal(frameDriven.intervals.length, 3, "Video-frame callbacks avoid an FA polling timer");
  const firstPresentedFrame = nextVideoFrame;
  firstPresentedFrame(0, { mediaTime: 1 });
  assert.equal(frameDriven.faSamples, 1);
  assert.equal(presentedFrameCallbacks.length, 2, "The sampler schedules itself for the next presented frame");
  const stalePresentedFrame = nextVideoFrame;
  frameDriven.c.setFaTracking(false);
  assert.equal(nextVideoFrame, null, "Disabling FA cancels the pending video-frame callback");
  stalePresentedFrame(0, { mediaTime: 1.05 });
  assert.equal(frameDriven.faSamples, 1, "A queued callback cannot sample after FA tracking is disabled");
  assert.deepEqual(constraintRequests.at(-1), { frameRate: { ideal: 10, max: 30 } });
  const pickup = fixture(async () => stream, { pickupTrackingEnabled: true });
  await pickup.c.connect();
  assert.deepEqual(
    pickup.intervals.map(({ ms }) => ms),
    [10000, 2000, 100, 100],
    "mob marker and optional pickup probes run at 10Hz",
  );
  pickup.video.currentTime += 0.1;
  pickup.intervals[3].fn();
  await flush();
  assert.equal(pickup.dropReads.length, 1, "a confirmed row reaches pickup OCR");
  assert.equal(pickup.dropReads[0].image.width, 336);
  assert.equal(pickup.dropReads[0].image.height, 22, "OCR receives a narrow row crop");
  assert.deepEqual(
    pickup.dropImageDraws.at(-1).slice(1, 5),
    [464, 432, 336, 22],
    "row crop stays within the lower-right feed and excludes unrelated HUD area",
  );
  pickup.c.stop();
  const restarted = fixture(async () => stream, {
    onNewSession: () => { restartedCount++; },
  });
  let restartedCount = 0;
  restarted.session.state.samples = [{ exp: 99 }];
  restarted.session.state.startAt = Date.now() - 60 * 60 * 1000;
  restarted.session.state.endAt = Date.now() - 16 * 60 * 1000;
  await restarted.c.connect();
  assert.equal(restarted.session.state.samples.length, 0, "a share after more than 15 minutes starts a fresh session");
  assert.equal(restarted.session.state.startAt > Date.now() - 1000, true);
  assert.equal(restarted.session.state.endAt, null);
  assert.equal(restartedCount, 1, "potion usage is reset with the new session callback");
  restarted.c.stop();
  const resumed = fixture(async () => stream);
  resumed.session.state.samples = [{ exp: 99 }];
  resumed.session.state.startAt = Date.now() - 60 * 60 * 1000;
  resumed.session.state.endAt = Date.now() - 10 * 60 * 1000;
  await resumed.c.connect();
  assert.equal(resumed.session.state.samples.length, 1, "a share resumed within 15 minutes stays in the same session");
  assert.equal(resumed.session.state.startAt < Date.now() - 15 * 60 * 1000, true);
  resumed.c.stop();
  const cancelled = fixture(async () => {
    throw Object.assign(Error("cancelled"), { name: "NotAllowedError" });
  });
  cancelled.session.state.samples = [{ exp: 99 }];
  cancelled.session.state.endAt = Date.now() - 16 * 60 * 1000;
  await cancelled.c.connect();
  assert.equal(cancelled.c.stream, null);
  assert.equal(cancelled.c.connecting, false);
  assert.match(cancelled.status.text, /cancelled/);
  assert.equal(cancelled.session.state.samples.length, 1, "a canceled share picker does not reset session history");
  const unsupported = fixture(undefined);
  await unsupported.c.connect();
  assert.match(unsupported.status.text, /unavailable/);
  const failed = fixture(async () => stream);
  failed.video.play = async () => {
    throw Error("Video playback unavailable");
  };
  await failed.c.connect();
  assert.equal(failed.c.stream, null);
  assert.equal(failed.session.state.running, false);
  for (const search of [
    "",
    "?capture=obs&overlay=1",
    "?capture=obs&overlay=1&debug=1",
  ]) {
    const d = dom(),
      stored = new Map(),
      storage = {
        getItem: (k) => stored.get(k) || null,
        setItem: (k, v) => stored.set(k, v),
      },
      app = App.mount({
        ...d,
        navigator: {},
        storage,
        location: { search },
        levelOcr: L,
        hudOcr: MapleHudOcr,
        hudRegions: require("../hud-regions"),
      });
    assert.ok(d.events.has("#shareGameBtn:click"));
    assert.equal(d.node(".app").innerHTML, "");
    assert.equal(d.node("#liveState").textContent, "READY");
    assert.deepEqual(d.timers.map((t) => t.ms), [1000, 5000, 10000]);
    assert.ok(stored.has("maple-track-v1"));
    app.dispose();
    assert.ok(!d.events.has("window:pagehide"));
  }
  {
    const d = dom(),
      frame = { dataset: {}, style: {} },
      pipWindow = {
        document: {
          title: "",
          querySelector: () => null,
          documentElement: { style: {} },
          body: {
            style: {},
            querySelector: () => null,
            replaceChildren(child) { this.child = child; },
          },
          createElement: (name) => {
            assert.equal(name, "iframe");
            return frame;
          },
        },
        focus() {},
        resizeTo(...args) { pipResizeArgs = args; },
      };
    Object.assign(d.node("#sharePreview"), {
      videoWidth: 1280,
      videoHeight: 720,
    });
    d.window.devicePixelRatio = 1;
    d.window.screen = { availHeight: 900 };
    let requestArgs,
      pipResizeArgs;
    d.window.documentPictureInPicture = {
      window: null,
      async requestWindow(...args) {
        requestArgs = args;
        return pipWindow;
      },
    };
    const app = App.mount({
      ...d,
      navigator: {},
      storage: { getItem: () => null, setItem() {} },
      location: { href: "https://example.test/tracker/", search: "" },
      levelOcr: L,
      hudOcr: MapleHudOcr,
      hudRegions: require("../hud-regions"),
    });
    await d.events.get("#alwaysOnTopCardBtn:click")();
    assert.deepEqual(
      requestArgs,
      [{ width: 600, height: 100 }],
      "PiP starts as a compact 600 by 100 strip",
    );
    assert.equal(frame.src, "https://example.test/tracker/?stream=1&bottom=1");
    assert.equal(pipWindow.document.body.child, frame);
    d.window.documentPictureInPicture.window = pipWindow;
    await d.events.get("#alwaysOnTopCardBtn:click")();
    assert.deepEqual(pipResizeArgs, [600, 100], "An already-open PiP card resizes to the compact horizontal layout");
    app.dispose();
  }
  console.log(
    "Browser capture: direct startup, ten-second full scans, two-second map probes, permissions, cleanup, cancellation, app boot and disposal passed.",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
