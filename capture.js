(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MapleCapture = factory();
})(typeof window === "undefined" ? globalThis : window, function () {
  "use strict";
  function create({
    navigator,
    video,
    document,
    session,
    recognition,
    reader,
    view,
    debugTools,
    debug = false,
    pickupTrackingEnabled = false,
    onNewSession = () => {},
    onFrame = null,
    onFaFrame = null,
    onInvalidate = () => {},
    now = Date.now,
    timers = { setTimeout, setInterval, clearInterval },
  }) {
    const PICKUP_TRACKING_ENABLED = pickupTrackingEnabled,
      FULL_SCAN_INTERVAL_MS = 10000,
      FA_SCAN_INTERVAL_MS = 50,
      FA_CAPTURE_FRAME_RATE = 20,
      DEFAULT_CAPTURE_FRAME_RATE = 10,
      MAX_CAPTURE_FRAME_RATE = 30,
      MAP_HEADER_POLL_INTERVAL_MS = 2000,
      MOB_SPAWN_POLL_INTERVAL_MS = 100,
      DROP_FEED_POLL_INTERVAL_MS = 100,
      SESSION_IDLE_RESET_MS = 15 * 60 * 1000,
      DROP_FEED_SCALE = 0.5,
      // Restrict the probe to the lower-right HUD; it reports stable new text
      // rows so OCR only receives a small crop around a newly added message.
      DROP_FEED_REGION = { x: 0.58, y: 0.68, w: 0.42, h: 0.32 },
      MAP_PROBE_SCALE = 0.5;
    let stream = null,
      timer = null,
      mapTimer = null,
      mobSpawnTimer = null,
      dropFeedTimer = null,
      faTimer = null,
      faTracking = false,
      mapProbeCanvas = null,
      mapProbeWidth = 0,
      mapProbeHeight = 0,
      mobSpawnCanvas = null,
      mobSpawnWidth = 0,
      mobSpawnHeight = 0,
      dropProbeCanvas = null,
      dropProbeWidth = 0,
      dropProbeHeight = 0,
      dropImageCanvas = null,
      lastDropVideoTime = null,
      lastMobSpawnVideoTime = null,
      faVideoFrameCallback = null,
      faRateTrack = null,
      faRateBoosted = false,
      generation = 0,
      busy = false,
      connecting = false,
      itemTask = null;
    const updateSession = (patch) => {
      if (typeof session.update === "function") session.update(patch);
      else Object.assign(session.state, patch);
    };
    const delay = (ms) =>
      new Promise((resolve) => timers.setTimeout(resolve, ms));
    function invalidate() {
      generation++;
      session.clearPending();
      reader.resetMapProbe?.();
      reader.resetMobSpawnProbe?.();
      reader.resetDropProbe?.();
      onInvalidate();
    }
    function stop() {
      invalidate();
      timers.clearInterval(timer);
      timers.clearInterval(mapTimer);
      timers.clearInterval(mobSpawnTimer);
      timers.clearInterval(dropFeedTimer);
      timers.clearInterval(faTimer);
      if (faVideoFrameCallback !== null)
        video.cancelVideoFrameCallback?.(faVideoFrameCallback);
      timer = mapTimer = mobSpawnTimer = dropFeedTimer = faTimer = null;
      faVideoFrameCallback = null;
      faRateTrack = null;
      faRateBoosted = false;
      if (mapProbeCanvas) {
        mapProbeCanvas.width = 0;
        mapProbeCanvas.height = 0;
      }
      mapProbeCanvas = null;
      mapProbeWidth = mapProbeHeight = 0;
      if (mobSpawnCanvas) {
        mobSpawnCanvas.width = 0;
        mobSpawnCanvas.height = 0;
      }
      mobSpawnCanvas = null;
      mobSpawnWidth = mobSpawnHeight = 0;
      if (dropProbeCanvas) {
        dropProbeCanvas.width = 0;
        dropProbeCanvas.height = 0;
      }
      if (dropImageCanvas) {
        dropImageCanvas.width = 0;
        dropImageCanvas.height = 0;
      }
      dropProbeCanvas = dropImageCanvas = null;
      dropProbeWidth = dropProbeHeight = 0;
      lastDropVideoTime = null;
      lastMobSpawnVideoTime = null;
      const prior = stream;
      stream = null;
      if (prior) prior.getTracks().forEach((track) => track.stop());
      video.pause();
      video.srcObject = null;
      recognition.reset();
      updateSession({
        running: false,
        paused: false,
        source: null,
        ...(prior ? { endAt: now() } : {}),
      });
      view.status(
        "waiting",
        "Sharing stopped. Your session readings are saved.",
      );
      view.update();
    }
    function syncFaTimer() {
      const shouldRun = !!(faTracking && stream && !session.state.paused && onFaFrame);
      const track = stream?.getVideoTracks?.()[0];
      if (track !== faRateTrack) {
        faRateTrack = track || null;
        faRateBoosted = false;
      }
      if (track?.applyConstraints && faRateBoosted !== shouldRun) {
        faRateBoosted = shouldRun;
        try {
          void Promise.resolve(track.applyConstraints({
            frameRate: {
              ideal: shouldRun ? FA_CAPTURE_FRAME_RATE : DEFAULT_CAPTURE_FRAME_RATE,
              max: MAX_CAPTURE_FRAME_RATE,
            },
          })).catch(() => {});
        } catch {}
      }
      if (!shouldRun) {
        if (faTimer !== null) timers.clearInterval(faTimer);
        faTimer = null;
        if (faVideoFrameCallback !== null)
          video.cancelVideoFrameCallback?.(faVideoFrameCallback);
        faVideoFrameCallback = null;
      } else if (faTimer === null && faVideoFrameCallback === null) {
        if (typeof video.requestVideoFrameCallback === "function") {
          const sampleNextFrame = () => {
            faVideoFrameCallback = null;
            if (!faTracking || !stream || session.state.paused || !video.videoWidth) return;
            onFaFrame(now());
            if (faTracking && stream && !session.state.paused)
              faVideoFrameCallback = video.requestVideoFrameCallback(sampleNextFrame);
          };
          faVideoFrameCallback = video.requestVideoFrameCallback(sampleNextFrame);
        } else {
          faTimer = timers.setInterval(() => {
            if (stream && !session.state.paused && video.readyState >= 2 && video.videoWidth)
              onFaFrame(now());
          }, FA_SCAN_INTERVAL_MS);
        }
      }
    }
    function setFaTracking(enabled) {
      faTracking = !!enabled;
      syncFaTimer();
    }
    async function captureFrame(force = false, forceMap = false, skipItems = false) {
      if (
        session.state.paused ||
        busy ||
        reader.busy ||
        !stream ||
        video.readyState < 2 ||
        !video.videoWidth
      )
        return;
      const run = generation,
        canvases = [],
        started = now();
      let stage = "capture",
        capturedCount = 0;
      busy = true;
      const cancelled = () =>
        run !== generation || session.state.paused || !stream;
      const capture = () => {
        const frame = document.createElement("canvas");
        canvases.push(frame);
        capturedCount++;
        frame.width = video.videoWidth;
        frame.height = video.videoHeight;
        frame.getContext("2d").drawImage(video, 0, 0);
        frame._capturedAt = now();
        return frame;
      };
      try {
        const automatic = force || view.isAutomatic(),
          firstTime = video.currentTime,
          firstFrame = video.getVideoPlaybackQuality?.().totalVideoFrames;
        let frame = capture(),
          result;
        if (automatic) {
          await delay(0);
          if (cancelled()) return;
          stage = "recognition";
          await recognition.decodeFrame(frame);
          if (cancelled()) return;
          result = await reader.read(frame, frame._capturedAt, {
            report: false,
            forceMap,
          });
          if (cancelled()) return;
          if (result?.retry) {
            await delay(250);
            if (cancelled()) return;
            const fresh =
              Number.isFinite(firstFrame) && firstFrame > 0
                ? video.getVideoPlaybackQuality?.().totalVideoFrames >
                  firstFrame
                : video.currentTime !== firstTime;
            if (fresh) {
              const prior = frame;
              frame = capture();
              prior.width = 0;
              prior.height = 0;
              delete prior._pixels;
              stage = "retry recognition";
              await recognition.decodeFrame(frame);
              if (cancelled()) return;
            }
          }
        }
        if (debug || !automatic) {
          stage = "preview";
          await view.previewFrame(frame, cancelled);
          if (cancelled()) return;
        }
        if (automatic && !result?.accepted)
          await reader.read(frame, frame._capturedAt);
        if (automatic && onFrame && !skipItems && !itemTask && !cancelled()) {
          // Item OCR owns this frame until it finishes. It never holds the EXP
          // scheduler or changes an EXP result, even if its worker fails/stalls.
          canvases.splice(canvases.indexOf(frame), 1);
          itemTask = Promise.resolve()
            .then(() => {
              if (!cancelled()) return onFrame(frame, frame._capturedAt, cancelled);
            })
            .catch(() => {
              /* Item failures belong to the item panel, not EXP capture status. */
            })
            .finally(() => {
              frame.width = 0;
              frame.height = 0;
              delete frame._pixels;
              itemTask = null;
            });
        }
      } catch (error) {
        if (run === generation) {
          view.captureError(stage, error);
          if (debug) {
            const failed = canvases.findLast(
              (frame) => frame.width > 0 && frame.height > 0,
            );
            if (failed)
              try {
                await debugTools.rejectFrame(
                  failed,
                  failed._capturedAt,
                  "capture-" + stage + "-error",
                );
              } catch (downloadError) {
                view.appendOutput(
                  "Could not save diagnostic frame: " +
                    (downloadError?.message || String(downloadError)),
                );
              }
          }
        }
      } finally {
        for (const frame of canvases) {
          frame.width = 0;
          frame.height = 0;
          delete frame._pixels;
        }
        busy = false;
        if (debug && run === generation)
          view.timing(now() - started, capturedCount);
      }
    }
    function pollMapHeader() {
      if (
        session.state.paused ||
        busy ||
        reader.busy ||
        !stream ||
        video.readyState < 2 ||
        !video.videoWidth ||
        !view.isAutomatic?.() ||
        !reader.observeMapProbe
      ) return;
      const run = generation,
        width = Math.max(1, Math.round(video.videoWidth * MAP_PROBE_SCALE)),
        height = Math.max(1, Math.round(video.videoHeight * MAP_PROBE_SCALE));
      if (!mapProbeCanvas) mapProbeCanvas = document.createElement("canvas");
      if (width !== mapProbeWidth || height !== mapProbeHeight) {
        mapProbeCanvas.width = mapProbeWidth = width;
        mapProbeCanvas.height = mapProbeHeight = height;
      }
      let pixels;
      try {
        const context = mapProbeCanvas.getContext("2d");
        context.drawImage(
          video,
          0,
          0,
          video.videoWidth,
          video.videoHeight,
          0,
          0,
          width,
          height,
        );
        pixels = context.getImageData(0, 0, width, height);
      } catch {
        return;
      }
      if (
        run === generation &&
        reader.observeMapProbe(pixels) &&
        !busy &&
        !reader.busy
      ) void captureFrame(false, true, true);
    }
    function pollMobSpawn() {
      if (
        session.state.paused ||
        !stream ||
        video.readyState < 2 ||
        !video.videoWidth ||
        !view.isAutomatic?.() ||
        !reader.observeMobSpawnProbe ||
        video.currentTime === lastMobSpawnVideoTime
      ) return;
      lastMobSpawnVideoTime = video.currentTime;
      const sourceX = 0,
        sourceY = Math.floor(video.videoHeight * 0.04),
        sourceWidth = Math.max(1, Math.floor(video.videoWidth * 0.22)),
        sourceHeight = Math.max(1, Math.floor(video.videoHeight * 0.21)),
        width = Math.max(1, Math.round(sourceWidth * MAP_PROBE_SCALE)),
        height = Math.max(1, Math.round(sourceHeight * MAP_PROBE_SCALE));
      if (!mobSpawnCanvas) mobSpawnCanvas = document.createElement("canvas");
      if (width !== mobSpawnWidth || height !== mobSpawnHeight) {
        mobSpawnCanvas.width = mobSpawnWidth = width;
        mobSpawnCanvas.height = mobSpawnHeight = height;
      }
      try {
        const context = mobSpawnCanvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(video, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height);
        reader.observeMobSpawnProbe(pixels);
      } catch {
        // Marker sampling is isolated from the full-resolution OCR pipeline.
      }
    }
    function pollDropFeed() {
      if (
        session.state.paused ||
        !stream ||
        video.readyState < 2 ||
        !video.videoWidth ||
        !view.isAutomatic?.() ||
        !reader.observeDropProbe ||
        !reader.readDropNotice ||
        video.currentTime === lastDropVideoTime
      ) return;
      lastDropVideoTime = video.currentTime;
      const sourceX = Math.round(video.videoWidth * DROP_FEED_REGION.x),
        sourceY = Math.round(video.videoHeight * DROP_FEED_REGION.y),
        sourceWidth = Math.max(
          1,
          Math.min(
            video.videoWidth - sourceX,
            Math.round(video.videoWidth * DROP_FEED_REGION.w),
          ),
        ),
        sourceHeight = Math.max(
          1,
          Math.min(
            video.videoHeight - sourceY,
            Math.round(video.videoHeight * DROP_FEED_REGION.h),
          ),
        ),
        width = Math.max(1, Math.round(sourceWidth * DROP_FEED_SCALE)),
        height = Math.max(1, Math.round(sourceHeight * DROP_FEED_SCALE));
      if (!dropProbeCanvas) dropProbeCanvas = document.createElement("canvas");
      if (width !== dropProbeWidth || height !== dropProbeHeight) {
        dropProbeCanvas.width = dropProbeWidth = width;
        dropProbeCanvas.height = dropProbeHeight = height;
      }
      let probe;
      try {
        const context = dropProbeCanvas.getContext("2d", {
          willReadFrequently: true,
        });
        context.drawImage(
          video,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          width,
          height,
        );
        probe = context.getImageData(0, 0, width, height);
      } catch {
        return;
      }
      const newRows = reader.observeDropProbe(probe);
      if (!newRows?.length) return;
      if (!dropImageCanvas) dropImageCanvas = document.createElement("canvas");
      if (
        dropImageCanvas.width !== sourceWidth ||
        dropImageCanvas.height !== sourceHeight
      ) {
        dropImageCanvas.width = sourceWidth;
        dropImageCanvas.height = sourceHeight;
      }
      try {
        const context = dropImageCanvas.getContext("2d", {
            willReadFrequently: true,
          }),
          probePadding = 2;
        for (const row of newRows) {
          const cropTop = Math.max(0, row.y - probePadding),
            cropBottom = Math.min(height, row.y + row.height + probePadding),
            top = sourceY + Math.floor((cropTop * sourceHeight) / height),
            bottom = sourceY + Math.ceil((cropBottom * sourceHeight) / height),
            cropHeight = Math.max(1, Math.min(sourceY + sourceHeight, bottom) - top);
          if (dropImageCanvas.height !== cropHeight) dropImageCanvas.height = cropHeight;
          context.drawImage(
            video,
            sourceX,
            top,
            sourceWidth,
            cropHeight,
            0,
            0,
            sourceWidth,
            cropHeight,
          );
          const image = context.getImageData(0, 0, sourceWidth, cropHeight);
          void reader.readDropNotice(image, now());
        }
      } catch {
        /* A drop-feed probe never interrupts EXP or map recognition. */
      }
    }
    async function downloadCurrentFrame() {
      if (!debug) return false;
      if (!stream || video.readyState < 2 || !video.videoWidth) {
        view.appendOutput("Start screen sharing before downloading a screenshot.");
        return false;
      }
      const frame = document.createElement("canvas");
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      frame.getContext("2d").drawImage(video, 0, 0);
      const timestamp = now();
      try {
        const blob = await new Promise((resolve, reject) => {
          try {
            frame.toBlob(resolve, "image/png");
          } catch (error) {
            reject(error);
          }
        });
        if (!blob) throw new Error("The browser could not encode the frame as PNG.");
        debugTools.downloadManualFrame(blob, timestamp);
        return true;
      } catch (error) {
        view.appendOutput(
          "Could not save screenshot: " + (error?.message || String(error)),
        );
        return false;
      } finally {
        frame.width = 0;
        frame.height = 0;
      }
    }
    async function connect() {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        view.status(
          "error",
          "Screen sharing is unavailable here. Open this page in Chrome or Edge using HTTPS or localhost.",
        );
        return;
      }
      connecting = true;
      view.update();
      let pending = null;
      try {
        pending = await navigator.mediaDevices.getDisplayMedia({
          video: {
            displaySurface: "window",
            width: { ideal: 3840 },
            height: { ideal: 2160 },
            frameRate: { ideal: DEFAULT_CAPTURE_FRAME_RATE, max: MAX_CAPTURE_FRAME_RATE },
          },
          audio: false,
        });
        stop();
        stream = pending;
        const run = generation;
        video.srcObject = pending;
        await video.play();
        if (run !== generation) return;
        pending.getVideoTracks()[0].addEventListener(
          "ended",
          () => {
            if (stream === pending) stop();
          },
          { once: true },
        );
        const connectedAt = now();
        if (
          Number.isFinite(session.state.endAt) &&
          connectedAt - session.state.endAt > SESSION_IDLE_RESET_MS
        ) {
          session.reset(connectedAt);
          onNewSession();
        }
        updateSession({
          running: true,
          source: "GAME WINDOW SHARED",
          startAt: session.state.startAt || connectedAt,
          endAt: null,
        });
        view.status("waiting", "Reading your game window…");
        view.update();
        timer = timers.setInterval(captureFrame, FULL_SCAN_INTERVAL_MS);
        // The small visual probe only triggers OCR after a stable title change.
        mapTimer = timers.setInterval(pollMapHeader, MAP_HEADER_POLL_INTERVAL_MS);
        // Scan only the minimap marker area at 10 Hz; no OCR runs in this loop.
        mobSpawnTimer = timers.setInterval(pollMobSpawn, MOB_SPAWN_POLL_INTERVAL_MS);
        if (PICKUP_TRACKING_ENABLED)
          dropFeedTimer = timers.setInterval(
            pollDropFeed,
            DROP_FEED_POLL_INTERVAL_MS,
          );
        syncFaTimer();
        await captureFrame();
      } catch (error) {
        if (pending) stop();
        view.status(
          "waiting",
          error.name === "NotAllowedError"
            ? "Screen sharing was cancelled or blocked. Click Share game window to try again."
            : "Could not start screen sharing: " + error.message,
        );
      } finally {
        connecting = false;
        view.update();
      }
    }
    function togglePause() {
      if (!stream) return;
      const paused = !session.state.paused;
      updateSession({ paused, running: !paused });
      invalidate();
      syncFaTimer();
      view.status(
        "waiting",
        session.state.paused
          ? "Session paused · readings are saved. Resume when ready."
          : "Resuming session · waiting for fresh readings",
      );
      view.update();
      if (!session.state.paused) captureFrame();
    }
    return {
      connect,
      stop,
      captureFrame,
      setFaTracking,
      downloadCurrentFrame,
      togglePause,
      invalidate,
      get stream() {
        return stream;
      },
      get videoSize() {
        return video.videoWidth > 0 && video.videoHeight > 0
          ? { width: video.videoWidth, height: video.videoHeight }
          : null;
      },
      get generation() {
        return generation;
      },
      get busy() {
        return busy;
      },
      get connecting() {
        return connecting;
      },
    };
  }
  return { create };
});
