(function (root, factory) {
  if (typeof module === "object" && module.exports)
    module.exports = factory(
      require("./quickslot-ocr"),
      require("./hud-regions"),
      require("./quickslot-session"),
      require("./quickslot-layout"),
      require("./potion-costs"),
      require("./quickslot-icon"),
    );
  else
    root.MapleQuickslots = factory(
      root.MapleQuickslotOcr,
      root.MapleHudRegions,
      root.MapleQuickslotSession,
      root.MapleQuickslotLayout,
      root.MaplePotionCosts,
      root.MapleQuickslotIcon,
    );
})(
  typeof window === "undefined" ? globalThis : window,
  function (Ocr, Regions, Session, Layout, Costs, Icon) {
    "use strict";
    const POTIONS = [
      ["red", "Red Potion"],
      ["orange", "Orange Potion"],
      ["white", "White Potion"],
      ["blue", "Blue Potion"],
      ["mana", "Mana Elixir"],
      ["meat", "Meat"],
      ["lemon", "Lemon"],
      ["hp", "Other HP potion"],
      ["mp", "Other MP potion"],
      ["both", "HP + MP potion"],
      ["other", "Other consumable"],
    ].map(([value, label]) => ({ value, label }));
    const FA_ALERT_KEY = "maple-track-fa-ready-alert-v1";
    const FA_AUTO_DETECT_KEY = "maple-track-fa-auto-detect-v1";
    const FA_SOUND_KEY = "maple-track-fa-ready-sound-v1";
    const FA_VISUAL_TINT_KEY = "maple-track-fa-ready-visual-tint-v1";
    function classifyFaReadiness(image, box) {
      if (!image?.data || !box || image.width <= 0 || image.height <= 0)
        return null;
      const x0 = Math.max(0, Math.floor(box.x + box.w * 0.16)),
        y0 = Math.max(0, Math.floor(box.y + box.h * 0.18)),
        x1 = Math.min(image.width, Math.ceil(box.x + box.w * 0.84)),
        y1 = Math.min(image.height, Math.ceil(box.y + box.h * 0.70)),
        samples = { red: 0, white: 0, total: 0 };
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const p = (y * image.width + x) * 4,
            r = image.data[p],
            g = image.data[p + 1],
            b = image.data[p + 2],
            min = Math.min(r, g, b),
            max = Math.max(r, g, b);
          samples.total++;
          if (r >= 100 && r > g * 1.23 && r > b * 1.18) samples.red++;
          if (min >= 160 && max - min <= 55) samples.white++;
        }
      const redRatio = samples.red / samples.total,
        whiteRatio = samples.white / samples.total;
      if (redRatio >= 0.5 && whiteRatio <= 0.15) return "not-ready";
      // The red overlay can take several frames to disappear as the slot
      // becomes ready. Accept a clear white majority early, while keeping a
      // separate red ceiling so mixed or uncertain frames remain unclassified.
      if (whiteRatio >= 0.28 && redRatio <= 0.35) return "ready";
      return null;
    }
    function validFaAlert(value) {
      return value &&
        (value.kind === "4x2" || value.kind === "4x3") &&
        Number.isInteger(value.slot) && value.slot >= 0 && value.slot < (value.kind === "4x2" ? 8 : 12) &&
        (value.phase === "unknown" || value.phase === "ready" || value.phase === "not-ready");
    }
    function hashCrop(image, box) {
      const x = Math.max(0, Math.floor(box.x)),
        y = Math.max(0, Math.floor(box.y)),
        width = Math.max(1, Math.min(image.width - x, Math.ceil(box.w))),
        height = Math.max(1, Math.min(image.height - y, Math.ceil(box.h)));
      let hash = 2166136261;
      for (let row = 0; row < height; row++) {
        const start = ((y + row) * image.width + x) * 4,
          end = start + width * 4;
        for (let i = start; i < end; i++)
          hash = Math.imul(hash ^ image.data[i], 16777619);
      }
      return width + ":" + height + ":" + hash;
    }
    function mount({
      document,
      window,
      storage,
      getCapture,
      onRejectedFrame = null,
      video = null,
      now = Date.now,
    }) {
      const q = (id) => document.querySelector(id),
        profiles = new Map(),
        cards = new Map(),
        cache = new Map(),
        emptyFrames = new Map(),
        faRateLabel = q("#faScanRate");
      let store = null,
        live = null,
        last = null,
        latestImage = null,
        drawnKind = null,
        revision = 0,
        busy = false,
        disposed = false,
        fault = "",
        worker = null,
        waiter = null,
        serial = 0,
        lastCostSnapshotAt = Number.NEGATIVE_INFINITY,
        workerFailed = false,
        faAlert = null,
        faAutoDetect = false,
        faAutoSlots = new Map(),
        faAudio = null,
        pendingFaReadySound = false,
        lastFaVideoTime = null,
        faFrameTimes = [],
        faHasSeenFrame = false,
        lastFaRateUpdateAt = Number.NEGATIVE_INFINITY,
        faRateTimer = null,
        faProbeCanvas = null,
        faProbeContext = null;
      try {
        const saved = JSON.parse(storage?.getItem(FA_ALERT_KEY) || "null");
        if (validFaAlert(saved)) faAlert = saved;
      } catch {}
      try {
        faAutoDetect = storage?.getItem(FA_AUTO_DETECT_KEY) === "true";
      } catch {}
      try {
        const savedSound = storage?.getItem(FA_SOUND_KEY),
          soundControl = q("#faAlertSound");
        if (soundControl && (savedSound === "true" || savedSound === "false"))
          soundControl.checked = savedSound === "true";
      } catch {}
      try {
        const savedTint = storage?.getItem(FA_VISUAL_TINT_KEY);
        if (savedTint === "true" || savedTint === "false")
          q("#faVisualTint").checked = savedTint === "true";
      } catch {}
      const saveFaAlert = () => {
        try {
          if (faAlert) storage?.setItem(FA_ALERT_KEY, JSON.stringify(faAlert));
          else storage?.setItem(FA_ALERT_KEY, "null");
        } catch {}
      };
      function updateFaScanRate(t = now()) {
        const cutoff = t - 1000;
        while (faFrameTimes.length && faFrameTimes[0] < cutoff) faFrameTimes.shift();
        const first = faFrameTimes[0],
          lastFrame = faFrameTimes[faFrameTimes.length - 1],
          fps = faFrameTimes.length > 1 && lastFrame > first
            ? (faFrameTimes.length - 1) * 1000 / (lastFrame - first)
            : null;
        if (faRateLabel) {
          let label = "FA scan: off";
          if (faAlert || faAutoDetect) {
            if (!faHasSeenFrame) label = "FA scan: waiting for frames";
            else if (faFrameTimes.length === 0) label = "FA scan: 0.0 fps";
            else if (fps === null) label = "FA scan: measuring…";
            else label = "FA scan: " + fps.toFixed(1) + " fps";
          }
          faRateLabel.textContent = label;
        }
      }
      function stopFaRateMonitor() {
        if (faRateTimer !== null) window?.clearInterval?.(faRateTimer);
        faRateTimer = null;
        faFrameTimes = [];
        faHasSeenFrame = false;
        lastFaVideoTime = null;
        updateFaScanRate();
      }
      function startFaRateMonitor() {
        faFrameTimes = [];
        faHasSeenFrame = false;
        lastFaRateUpdateAt = Number.NEGATIVE_INFINITY;
        updateFaScanRate();
        if (faRateTimer === null)
          faRateTimer = window?.setInterval?.(() => updateFaScanRate(), 500) ?? null;
      }
      function recordFaFrame(t) {
        faHasSeenFrame = true;
        faFrameTimes.push(t);
        while (faFrameTimes.length && faFrameTimes[0] < t - 1000) faFrameTimes.shift();
        if (t - lastFaRateUpdateAt >= 250) {
          lastFaRateUpdateAt = t;
          updateFaScanRate(t);
        }
      }
      function unlockFaAudio() {
        try {
          const Audio = window?.AudioContext || window?.webkitAudioContext;
          if (Audio && !faAudio) faAudio = new Audio();
          void resumeFaAudio().then((ready) => {
            if (ready) playPendingFaReadySound();
          });
        } catch {}
      }
      function resumeFaAudio() {
        if (!faAudio) return Promise.resolve(false);
        if (faAudio.state === "running") return Promise.resolve(true);
        try {
          // A resume attempted by background tracking can remain pending until
          // a browser gesture. Do not deduplicate it: a later gesture must be
          // allowed to call resume() again with active user activation.
          return Promise.resolve(faAudio.resume?.())
            .then(() => faAudio?.state === "running")
            .catch(() => false);
        } catch {
          return Promise.resolve(false);
        }
      }
      function playFaReadyTone() {
        if (!q("#faAlertSound")?.checked || !faAudio || faAudio.state !== "running") return false;
        try {
          const oscillator = faAudio.createOscillator(),
            gain = faAudio.createGain(),
            start = faAudio.currentTime;
          oscillator.type = "triangle";
          oscillator.frequency.setValueAtTime(1180, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.18, start + 0.004);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.13);
          oscillator.connect(gain);
          gain.connect(faAudio.destination);
          oscillator.start(start);
          oscillator.stop(start + 0.14);
          return true;
        } catch {
          return false;
        }
      }
      function stopFaReadyPulse() {
        pendingFaReadySound = false;
      }
      function playPendingFaReadySound() {
        if (!pendingFaReadySound || !q("#faAlertSound")?.checked) return false;
        if (!playFaReadyTone()) return false;
        pendingFaReadySound = false;
        return true;
      }
      function soundFaReady() {
        if (!q("#faAlertSound")?.checked) return;
        pendingFaReadySound = true;
        if (!playPendingFaReadySound()) unlockFaAudio();
      }
      function setFaAutoStatus(message) {
        const status = q("#faAutoStatus");
        if (status) status.textContent = message;
      }
      function setFaAutoEnabled(enabled) {
        faAutoDetect = enabled;
        faAutoSlots.clear();
        try {
          storage?.setItem(FA_AUTO_DETECT_KEY, String(enabled));
        } catch {}
        if (enabled) {
          unlockFaAudio();
          lastFaVideoTime = null;
          startFaRateMonitor();
          getCapture()?.setFaTracking?.(true);
          setFaAutoStatus("Watching quickslots. Wait for the FA icon to change from red to ready.");
        } else if (!faAlert) {
          getCapture()?.setFaTracking?.(false);
          stopFaRateMonitor();
          setFaAutoStatus("Auto-detection is off.");
        }
        render();
      }
      function startFaAutoDetect() {
        if (!live) {
          setFaAutoStatus("Share the game and wait for quickslots before starting auto-detection.");
          return false;
        }
        if (faAlert) {
          faAlert = null;
          saveFaAlert();
        }
        setFaAutoEnabled(true);
        return true;
      }
      function consumeAutoFaState(index, state) {
        let progress = faAutoSlots.get(index);
        if (!progress) {
          progress = { state: null, streak: 0, sawNotReady: false, matched: false };
          faAutoSlots.set(index, progress);
        }
        if (!state) {
          progress.state = null;
          progress.streak = 0;
          return;
        }
        progress.streak = progress.state === state ? progress.streak + 1 : 1;
        progress.state = state;
        if (state === "not-ready" && progress.streak >= 3) progress.sawNotReady = true;
        if (state === "ready" && progress.streak >= 3 && progress.sawNotReady)
          progress.matched = true;
      }
      function finishFaAutoIfUnique(t) {
        const candidates = [...faAutoSlots]
          .filter(([, progress]) => progress.matched)
          .map(([index]) => index);
        if (candidates.length > 1) {
          setFaAutoStatus("More than one slot matched. Auto-detection is waiting; use Track FA slot if needed.");
          return false;
        }
        if (!candidates.length) {
          setFaAutoStatus("Watching quickslots. Wait for the FA icon to change from red to ready.");
          return false;
        }
        const index = candidates[0], kind = live?.kind;
        setFaAutoEnabled(false);
        setFaAutoStatus("FA detected in Slot " + (index + 1) + ". The ready alert is active.");
        if (configureFaSlot(index)) observeFaState("ready", kind, t);
        return true;
      }
      function configureFaSlot(index) {
        if (!live || !Number.isInteger(index) || index < 0 || index >= live.count)
          return false;
        stopFaReadyPulse();
        if (faAutoDetect) {
          faAutoDetect = false;
          faAutoSlots.clear();
          try { storage?.setItem(FA_AUTO_DETECT_KEY, "false"); } catch {}
        }
        unlockFaAudio();
        faAlert = {
          kind: live.kind,
          slot: index,
          phase: "unknown",
          alerted: false,
          lastSampleAt: null,
        };
        lastFaVideoTime = null;
        startFaRateMonitor();
        saveFaAlert();
        getCapture()?.setFaTracking?.(true);
        render();
        return true;
      }
      function observeFaState(state, kind, t) {
        if (!faAlert || faAlert.kind !== kind || !state ||
            (Number.isFinite(faAlert.lastSampleAt) && t <= faAlert.lastSampleAt)) return false;
        faAlert.lastSampleAt = t;
        if (faAlert.phase === "unknown") {
          faAlert.phase = state;
          faAlert.alerted = state === "ready";
          saveFaAlert();
          if (faAlert.alerted) soundFaReady();
          else stopFaReadyPulse();
          render();
          return true;
        }
        if (state === faAlert.phase) return false;
        const becameReady = state === "ready";
        faAlert.phase = state;
        faAlert.alerted = becameReady;
        saveFaAlert();
        if (becameReady) soundFaReady();
        else stopFaReadyPulse();
        render();
        return true;
      }
      function sampleFaImage(image, t = now()) {
        if (faAutoDetect && live && live.kind === drawnKind) {
          for (let index = 0; index < live.count; index++) {
            const slot = live.slots[index];
            if (!slot || store?.state.items.some((item) => item.slot === index) ||
                Icon.clearlyEmpty(image, slot.box)) continue;
            consumeAutoFaState(index, classifyFaReadiness(image, slot.box));
          }
          return finishFaAutoIfUnique(t);
        }
        if (!faAlert || !live || faAlert.kind !== live.kind) return false;
        const slot = live.slots[faAlert.slot];
        return slot && observeFaState(classifyFaReadiness(image, slot.box), live.kind, t);
      }
      function sampleFaFrame(t = now()) {
        if ((!faAlert && !faAutoDetect) || !live || !video || video.readyState < 2 || !video.videoWidth ||
            (faAlert && faAlert.kind !== live.kind))
          return false;
        const frameTime = video.currentTime;
        if (Number.isFinite(frameTime) && frameTime === lastFaVideoTime) return false;
        lastFaVideoTime = Number.isFinite(frameTime) ? frameTime : null;
        recordFaFrame(t);
        try {
          if (!faProbeCanvas) {
            faProbeCanvas = document.createElement("canvas");
            faProbeCanvas.width = faProbeCanvas.height = 32;
            faProbeContext = faProbeCanvas.getContext("2d", { willReadFrequently: true });
          }
          if (faAutoDetect) {
            for (let index = 0; index < live.count; index++) {
              const slot = live.slots[index];
              if (!slot || store?.state.items.some((item) => item.slot === index)) continue;
              faProbeContext.drawImage(video, slot.box.x, slot.box.y, slot.box.w, slot.box.h, 0, 0, 32, 32);
              const image = faProbeContext.getImageData(0, 0, 32, 32),
                box = { x: 0, y: 0, w: image.width, h: image.height };
              if (!Icon.clearlyEmpty(image, box))
                consumeAutoFaState(index, classifyFaReadiness(image, box));
            }
            return finishFaAutoIfUnique(t);
          }
          const slot = live.slots[faAlert.slot];
          if (!slot) return false;
          faProbeContext.drawImage(video, slot.box.x, slot.box.y, slot.box.w, slot.box.h, 0, 0, 32, 32);
          const image = faProbeContext.getImageData(0, 0, 32, 32);
          return observeFaState(
            classifyFaReadiness(image, { x: 0, y: 0, w: image.width, h: image.height }),
            live.kind,
            t,
          );
        } catch {
          return false;
        }
      }
      function getStore(kind) {
        if (!profiles.has(kind))
          profiles.set(
            kind,
            Session.create({
              storage,
              key: Session.KEY + ":" + kind,
              onChange: () => render(true),
            }),
          );
        return profiles.get(kind);
      }
      function stopWorker() {
        if (waiter) {
          window.clearTimeout(waiter.timer);
          waiter.resolve(null);
          waiter = null;
        }
        worker?.terminate();
        worker = null;
      }
      function restart() {
        revision++;
        stopWorker();
        cache.clear();
      }
      async function job(kind, image, geometry = null) {
        if (!window?.Worker)
          return kind === "layout"
            ? Layout.scan({ ...geometry, patch: image })
            : kind === "slot"
              ? Ocr.recognizeSlot(image)
              : Ocr.recognize(image);
        if (workerFailed) return null;
        if (!worker) {
          try {
            worker = new window.Worker(
              new URL("quickslot-worker.js?v=11", window.location.href),
            );
          } catch {
            workerFailed = true;
            fault = "Potion reader could not start. Reload to retry.";
            return null;
          }
          worker.onmessage = (e) => {
            if (!waiter || waiter.id !== e.data.id) return;
            const done = waiter;
            waiter = null;
            window.clearTimeout(done.timer);
            done.resolve(e.data.result);
          };
          worker.onerror = () => {
            workerFailed = true;
            fault = "Potion reader could not load. Reload to retry.";
            stopWorker();
          };
        }
        return new Promise((resolve) => {
          const id = ++serial,
            timer = window.setTimeout(() => {
              workerFailed = true;
              fault = "Potion reader timed out. Reload to retry.";
              stopWorker();
            }, 3000);
          waiter = { id, resolve, timer };
          try {
            worker.postMessage({ id, kind, image, geometry }, [
              image.data.buffer,
            ]);
          } catch {
            workerFailed = true;
            fault = "Potion reading unavailable. Reload to retry.";
            stopWorker();
          }
        });
      }
      const number = (n) =>
        n === null || n === undefined ? "—" : Math.round(n).toLocaleString();
      function assignSlot(index, type) {
        if (
          !live ||
          !store ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= live.count
        )
          return false;
        const potion = POTIONS.find((p) => p.value === type);
        if (type && !potion) return false;
        const existing = store.state.items.find((i) => i.slot === index);
        if (existing?.potionType === type) return true;
        emptyFrames.delete(index);
        restart();
        if (existing) store.remove(existing.id);
        if (potion) {
          const s = live.slots[index];
          store.add(potion.label, s.quantity, live.width, live.height, null, {
            slot: index,
            potionType: type,
          });
          if (!store.state.enabled) store.enable(true);
        }
        render();
        return true;
      }
      function autoDetectPotionTypes(image = null, report = true) {
        const status = q("#quickslotAutoStatus");
        if (!live || !store) {
          if (status) status.textContent = "Share the game and wait for quickslots first.";
          return { detected: [], uncertain: 0, skipped: 0 };
        }
        image = image || latestImage;
        const detected = [], labels = new Set();
        let uncertain = 0, skipped = 0;
        for (let index = 0; index < live.count; index++) {
          if (store.state.items.some((item) => item.slot === index)) {
            skipped++;
            continue;
          }
          const slot = live.slots[index], card = cards.get(index);
          let sample = image, box = slot?.box;
          if (!sample) {
            try {
              sample = card?.thumb.getContext("2d", { willReadFrequently: true })
                .getImageData(0, 0, card.thumb.width, card.thumb.height);
              box = sample && { x: 0, y: 0, w: sample.width, h: sample.height };
            } catch {
              sample = null;
            }
          }
          if (!sample || !slot) {
            uncertain++;
            continue;
          }
          if (Icon.clearlyEmpty(sample, box)) {
            skipped++;
            continue;
          }
          const type = Icon.classifyPotionType(sample, box),
            potion = POTIONS.find((candidate) => candidate.value === type);
          if (!potion || !Costs.catalog[type]) {
            uncertain++;
            continue;
          }
          // A potion-like color alone can also occur in skill art. Confirm a
          // readable stack quantity before assigning a consumable type.
          const quantity = slot.quantity,
            quantityCrop = Regions.crop(sample, {
              x: quantity.x * sample.width,
              y: quantity.y * sample.height,
              w: quantity.w * sample.width,
              h: quantity.h * sample.height,
            }),
            quantityRead = Ocr.recognizeSlot(quantityCrop);
          if (!Number.isInteger(quantityRead?.count) || quantityRead.confidence < 90) {
            uncertain++;
            continue;
          }
          store.add(potion.label, slot.quantity, live.width, live.height, null, {
            slot: index,
            potionType: type,
          });
          detected.push(index);
          labels.add(potion.label);
        }
        if (detected.length || report) render(detected.length > 0);
        if (status && (detected.length || report)) status.textContent = detected.length
          ? "Auto-detected " + [...labels].join(", ") + ". Enable potion counts separately when you want to track usage."
          : "No high-confidence potion matches. Other or uncertain slots stay unassigned.";
        return { detected, uncertain, skipped };
      }
      function makeGrid(layout) {
        cards.clear();
        const grid = q("#quickslotGrid");
        grid.innerHTML = "";
        grid.style.gridTemplateColumns = "repeat(4,minmax(130px,1fr))";
        for (let index = 0; index < layout.count; index++) {
          const card = document.createElement("div");
          card.className = "quickslot-card";
          const head = document.createElement("div");
          head.className = "quickslot-card-head";
          const label = document.createElement("span");
          label.textContent = "Slot " + (index + 1);
          const thumb = document.createElement("canvas");
          thumb.width = thumb.height = 48;
          thumb.setAttribute("aria-label", "Captured game slot " + (index + 1));
          head.appendChild(label);
          head.appendChild(thumb);
          card.appendChild(head);
          const select = document.createElement("select");
          select.setAttribute(
            "aria-label",
            "Potion type for slot " + (index + 1),
          );
          for (const p of [{ value: "", label: "Not tracked" }, ...POTIONS]) {
            const option = document.createElement("option");
            option.value = p.value;
            option.textContent = p.label;
            select.appendChild(option);
          }
          select.addEventListener("change", () =>
            assignSlot(index, select.value),
          );
          card.appendChild(select);
          const priceLabel = document.createElement("label");
          priceLabel.className = "quickslot-price";
          priceLabel.textContent = "Mesos / item";
          const price = document.createElement("input");
          price.type = "number";
          price.min = "0";
          price.max = "1000000000";
          price.step = "any";
          price.placeholder = "Enter price";
          price.setAttribute(
            "aria-label",
            "Mesos per item for slot " + (index + 1),
          );
          price.addEventListener("change", () => {
            const item = store?.state.items.find((i) => i.slot === index);
            if (!item) return;
            const value =
              price.value.trim() === "" ? null : Number(price.value);
            if (value !== null && !Costs.validPrice(value)) {
              price.value =
                Costs.price(item) === null ? "" : String(Costs.price(item));
              return;
            }
            store.setUnitCost(item.id, value);
            price.value =
              Costs.price(item) === null ? "" : String(Costs.price(item));
          });
          const priceHint = document.createElement("small");
          priceLabel.appendChild(price);
          priceLabel.appendChild(priceHint);
          card.appendChild(priceLabel);
          const remaining = document.createElement("div");
          remaining.className = "quickslot-count";
          card.appendChild(remaining);
          const usage = document.createElement("div");
          usage.className = "quickslot-usage";
          card.appendChild(usage);
          const status = document.createElement("div");
          status.className = "quickslot-status";
          card.appendChild(status);
          const faButton = document.createElement("button");
          faButton.type = "button";
          faButton.className = "btn quickslot-fa-button";
          faButton.addEventListener("click", () => {
            if (faAutoDetect) setFaAutoEnabled(false);
            if (faAlert?.kind === drawnKind && faAlert.slot === index) {
              stopFaReadyPulse();
              faAlert = null;
              stopFaRateMonitor();
              saveFaAlert();
              getCapture()?.setFaTracking?.(false);
              render();
            } else configureFaSlot(index);
          });
          card.appendChild(faButton);
          const faStatus = document.createElement("div");
          faStatus.className = "quickslot-fa-status";
          faStatus.setAttribute("role", "status");
          faStatus.setAttribute("aria-live", "polite");
          card.appendChild(faStatus);
          cards.set(index, {
            card,
            thumb,
            select,
            priceLabel,
            price,
            priceHint,
            remaining,
            usage,
            status,
            faButton,
            faStatus,
          });
          grid.appendChild(card);
        }
        drawnKind = layout.kind;
      }
      function render(forceSnapshot = false) {
        if (!q("#quickslotItems")) return;
        const autoButton = q("#autoDetectFa");
        if (autoButton) {
          autoButton.textContent = faAutoDetect ? "Stop auto-detection" : "Auto-detect FA slot";
          autoButton.disabled = !live && !faAutoDetect;
        }
        const potionAutoButton = q("#autoDetectPotionTypes");
        if (potionAutoButton) potionAutoButton.disabled = !live;
        const snapshotTime = now();
        if (forceSnapshot || snapshotTime - lastCostSnapshotAt >= 10000) {
          try {
            const inventoryLayout = live || last;
            storage?.setItem(
              Costs.KEY,
              JSON.stringify(
                Costs.snapshot(
                  store,
                  !!live,
                  snapshotTime,
                  inventoryLayout ? Session.KEY + ":" + inventoryLayout.kind : null,
                ),
              ),
            );
            lastCostSnapshotAt = snapshotTime;
          } catch {}
        }
        q("#trackItems").checked = store?.state.enabled === true;
        q("#trackItems").disabled = !live;
        q("#quickslotLayoutState").textContent = live
          ? live.count + " SLOTS DETECTED"
          : getCapture()?.stream
            ? "LOOKING FOR QUICKSLOTS"
            : "WAITING FOR SHARING";
        q("#itemTrackingState").textContent =
          fault ||
          (!live
            ? "Keep the quickslots and bottom HUD visible."
            : !store.state.items.length
              ? "Known potion icons are detected during scans. Enable potion counts to track usage."
              : store.state.enabled
                ? "Reading selected slots every 10 seconds."
                : "Potion tracking paused.");
        const displayed = live || last;
        q("#itemsEmpty").hidden = !!displayed;
        if (!displayed) return;
        if (drawnKind !== displayed.kind) makeGrid(displayed);
        for (const [index, c] of cards) {
          const item = store?.state.items.find((i) => i.slot === index),
            type = item?.potionType || "";
          if (c.select.value !== type) c.select.value = type;
          c.select.disabled = !live;
          c.priceLabel.hidden = !item || !Costs.catalog[type];
          c.price.disabled = !live;
          const price = item ? Costs.price(item) : null;
          if (document.activeElement !== c.price)
            c.price.value = price === null ? "" : String(price);
          c.priceHint.textContent =
            item?.unitCost !== null && item?.unitCost !== undefined
              ? "Custom price · clear to reset"
              : price === null
                ? "Enter your purchase price"
                : "NPC default · edit for your purchase";
          c.card.classList.toggle("slot-inactive", !live);
          c.remaining.textContent = item
            ? "Remaining " + number(item.count)
            : "Not tracked";
          c.usage.textContent = item
            ? "Used " +
              number(item.used) +
              " · Restocked " +
              number(item.restocked || 0) +
              " · " +
              number(store.rate(item, now())) +
              " / hour · 5m"
            : "";
          c.status.textContent = !live
            ? "Waiting for quickslots"
            : !item
              ? "Select potion type"
              : item.at === null || now() - item.at > 25000
                ? item.status === "Reading"
                  ? "Waiting for a fresh count"
                  : item.status
                : item.status;
          const isFa = faAlert?.kind === displayed.kind && faAlert.slot === index;
          c.faButton.textContent = isFa ? "Stop FA alert" : "Track FA slot";
          c.faButton.disabled = !live;
          c.faStatus.textContent = !isFa
              ? "FA ready alert off"
              : faAlert.phase === "unknown"
                ? "Detecting FA state…"
                : faAlert.phase === "ready" && !faAlert.alerted
                  ? "FA ready · monitoring"
              : faAlert.phase === "not-ready"
                ? "FA not ready · waiting for ready state"
                : "FINAL ATTACK READY!";
          c.card.classList.toggle("quickslot-fa-ready", isFa && !!faAlert.alerted);
          c.card.classList.toggle("quickslot-fa-selected", isFa);
        }
      }
      q("#faAlertSound")?.addEventListener("change", () => {
        const enabled = q("#faAlertSound").checked;
        try {
          storage?.setItem(FA_SOUND_KEY, String(enabled));
        } catch {}
        if (enabled) {
          if (faAlert?.phase === "ready" && faAlert.alerted) soundFaReady();
          else unlockFaAudio();
        }
        else {
          stopFaReadyPulse();
          faAudio?.suspend?.();
        }
      });
      q("#autoDetectFa")?.addEventListener("click", () => {
        if (faAutoDetect) setFaAutoEnabled(false);
        else startFaAutoDetect();
      });
      q("#autoDetectPotionTypes")?.addEventListener("click", () => autoDetectPotionTypes());
      q("#faVisualTint")?.addEventListener("change", () => {
        try {
          storage?.setItem(FA_VISUAL_TINT_KEY, String(q("#faVisualTint").checked));
        } catch {}
      });
      const activateFaAudio = () => {
        if (q("#faAlertSound")?.checked) {
          unlockFaAudio();
          playPendingFaReadySound();
        }
      };
      if (faAlert || faAutoDetect) startFaRateMonitor();
      else updateFaScanRate();
      setFaAutoStatus(faAutoDetect
        ? "Auto-detection is on. Share the game and wait for an FA cooldown cycle."
        : "Auto-detection is off.");
      window?.addEventListener?.("pointerdown", activateFaAudio, true);
      window?.addEventListener?.("keydown", activateFaAudio, true);
      if (faAlert?.phase === "ready" && faAlert.alerted) soundFaReady();
      q("#trackItems")?.addEventListener("change", () => {
        if (!store) return;
        restart();
        workerFailed = false;
        fault = "";
        store.enable(q("#trackItems").checked);
      });
      q("#resetItems")?.addEventListener("click", () => {
        restart();
        store?.reset();
      });
      q("#rescanItems")?.addEventListener("click", () => {
        restart();
        workerFailed = false;
        fault = "";
        live = null;
        last = null;
        store?.invalidate();
        render();
        getCapture()?.captureFrame(true);
      });
      async function process(frame, t, cancelled = () => false) {
        if (disposed || busy || cancelled()) return;
        busy = true;
        let run = revision;
        const stopped = () => disposed || cancelled() || run !== revision;
        try {
          const image =
              frame._pixels ||
              frame
                .getContext("2d")
                .getImageData(0, 0, frame.width, frame.height),
            prepared = Layout.prepare(image, last);
          latestImage = image;
          let found = null;
          if (prepared) {
            const { patch, ...geometry } = prepared;
            found = await job("layout", patch, geometry);
            if (stopped()) return;
          }
          if (!found) {
            emptyFrames.clear();
            live = null;
            store?.invalidate();
            render();
            return;
          }
          if (!store || last?.kind !== found.kind) {
            emptyFrames.clear();
            store?.invalidate();
            revision++;
            run = revision;
            cache.clear();
            store = getStore(found.kind);
            store.invalidate();
          }
          live = last = found;
          fault = "";
          render();
          for (const s of found.slots) {
            const c = cards.get(s.index),
              b = s.box;
            if (c)
              c.thumb
                .getContext("2d")
                .drawImage(frame, b.x, b.y, b.w, b.h, 0, 0, 48, 48);
          }
          autoDetectPotionTypes(image, false);
          // A blank icon is expected when a tracked stack runs out. Require
          // two distinct, nearby captures before clearing to ride out effects,
          // cursor overlap, and temporary capture artifacts.
          for (const item of [...store.state.items]) {
            if (!Number.isInteger(item.slot)) continue;
            const slot = found.slots[item.slot];
            if (!slot) continue;
            if (!Icon.clearlyEmpty(image, slot.box)) {
              emptyFrames.delete(item.slot);
              continue;
            }
            const previous = emptyFrames.get(item.slot);
            if (!previous || t <= previous.t || t - previous.t > 25000) {
              emptyFrames.set(item.slot, { count: 1, t });
              continue;
            }
            if (previous.count + 1 < 2) {
              emptyFrames.set(item.slot, { count: previous.count + 1, t });
              continue;
            }
            emptyFrames.delete(item.slot);
            cache.delete(item.id);
            store.remove(item.id);
          }
          if (!store.state.enabled) return;
          const unreadableSlots = [],
            observations = [];
          for (const item of [...store.state.items]) {
            if (stopped() || !store.state.enabled) return;
            const slot = found.slots[item.slot];
            if (!slot) continue;
            if (item.width !== image.width || item.height !== image.height) {
              item.at = null;
              item.pending = null;
            }
            item.width = image.width;
            item.height = image.height;
            item.region = slot.quantity;
            const r = slot.quantity,
              box = {
                x: r.x * image.width,
                y: r.y * image.height,
                w: r.w * image.width,
                h: r.h * image.height,
              },
              key = hashCrop(image, box),
              prior = cache.get(item.id),
              result =
                prior?.key === key
                  ? prior.result
                  : await job("slot", Regions.crop(image, box));
            if (stopped() || !store.state.enabled) return;
            cache.set(item.id, { key, result });
            observations.push({ id: item.id, result, t });
            if (!Number.isInteger(result?.count) || result.confidence < 90)
              unreadableSlots.push(item.slot + 1);
          }
          store.observeBatch(observations);
          if (unreadableSlots.length && !stopped()) {
            try {
              await onRejectedFrame?.(
                frame,
                t,
                "quickslot-unreadable-s" + unreadableSlots.slice(0, 8).join("-") +
                  (unreadableSlots.length > 8
                    ? "-plus-" + (unreadableSlots.length - 8)
                    : ""),
                stopped,
              );
            } catch {
              /* Saving diagnostics must not interrupt tracking. */
            }
          }
        } catch (e) {
          fault = "Potion reading unavailable: " + (e.message || String(e));
        } finally {
          busy = false;
          render();
        }
      }
      render();
      return {
        get store() {
          return store;
        },
        get layout() {
          return live;
        },
        configureFaSlot,
        sampleFaFrame,
        sampleFaImage,
        get faAlert() {
          return faAlert ? { ...faAlert } : null;
        },
        get faAutoDetect() {
          return faAutoDetect;
        },
        startFaAutoDetect,
        autoDetectPotionTypes,
        assignSlot,
        process,
        render,
        invalidate() {
          restart();
          stopFaReadyPulse();
          live = null;
          for (const s of profiles.values()) s.invalidate();
          render();
        },
        resetSession() {
          restart();
          for (const kind of ["4x2", "4x3"]) getStore(kind).reset();
        },
        dispose() {
          disposed = true;
          latestImage = null;
          restart();
          window?.removeEventListener?.("pointerdown", activateFaAudio, true);
          window?.removeEventListener?.("keydown", activateFaAudio, true);
          getCapture()?.setFaTracking?.(false);
          stopFaReadyPulse();
          faAutoDetect = false;
          faAutoSlots.clear();
          stopFaRateMonitor();
          faAudio?.close?.();
          faAudio = null;
          faProbeCanvas = faProbeContext = null;
        },
      };
    }
    return {
      mount,
      createStore: Session.create,
      validRegion: Session.validRegion,
      POTIONS,
      classifyFaReadiness,
    };
  },
);
