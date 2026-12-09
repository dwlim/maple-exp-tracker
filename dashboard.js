(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./potion-costs"), require("./map-sessions"), require("./quickslot-session"), require("./mob-spawn"));
  else root.MapleDashboard = factory(root.MaplePotionCosts, root.MapleMapSessions, root.MapleQuickslotSession, root.MapleMobSpawn);
})(typeof window === "undefined" ? globalThis : window, function (PotionCosts, MapSessions, QuickslotSession, MobSpawn) {
  "use strict";
  function sessionPotionUsage(storage) {
    const totals = {
      hp: 0,
      mp: 0,
      both: 0,
      restocked: 0,
      configured: false,
      observed: false,
    };
    if (!storage?.getItem || !Array.isArray(QuickslotSession?.STORE_KEYS))
      return totals;
    for (const key of QuickslotSession.STORE_KEYS) {
      let saved;
      try {
        saved = JSON.parse(storage.getItem(key) || "null");
      } catch {}
      for (const item of Array.isArray(saved?.items) ? saved.items : []) {
        const group = PotionCosts.catalog[item?.potionType]?.group;
        if (!["hp", "mp", "both"].includes(group)) continue;
        totals.configured = true;
        if (Number.isInteger(item.count) && item.count >= 0)
          totals.observed = true;
        if (Number.isFinite(item.used) && item.used >= 0)
          totals[group] += item.used;
        if (Number.isFinite(item.restocked) && item.restocked >= 0)
          totals.restocked += item.restocked;
      }
    }
    return totals;
  }
  function readPotionSnapshot(storage) {
    try {
      return JSON.parse(storage?.getItem(PotionCosts.KEY) || "{}") || {};
    } catch {
      return {};
    }
  }
  function readPotionInventory(storage, state) {
    const key = state?.inventoryKey;
    if (
      storage?.getItem &&
      Array.isArray(QuickslotSession?.STORE_KEYS) &&
      QuickslotSession.STORE_KEYS.includes(key)
    ) {
      try {
        const saved = JSON.parse(storage.getItem(key) || "{}");
        if (Array.isArray(saved?.items)) return saved.items;
      } catch {}
    }
    return Array.isArray(state?.items) ? state.items : [];
  }
  function create({
    document,
    window,
    session,
    recognition,
    localOcr,
    getCapture,
    storage,
    debug = false,
    now: clock = Date.now,
  }) {
    const q = (s) => document.querySelector(s),
      { state, samples, save } = session,
      updateState = session.update || ((patch) => {
        Object.assign(state, patch);
        save();
      }),
      { required, totalExp } = session.math;
    const fmt = (n) => Math.round(n || 0).toLocaleString("en-US"),
      setTimeout = window.setTimeout.bind(window);
    const currentRegions = (image) => recognition.currentRegions(image);
    let selecting = null,
      dragStart = null,
      dragCurrent = null,
      lastMapSessionRenderKey = null,
      lastDropNoticeRenderKey = null,
      mobSpawnTimer = null;
    function updateMobSpawn() {
      const spawnEstimate = q("#mobSpawnEstimate");
      if (!spawnEstimate) return;
      spawnEstimate.textContent = "NEXT MOB SPAWN · " + MobSpawn.label(MobSpawn.read(storage, clock()));
    }
    function update() {
      const captureStream = getCapture()?.stream,
        now = clock(),
        potionState = readPotionSnapshot(storage),
        allSamples = samples(),
        mapVisits = MapSessions.create(state, now, totalExp),
        activeMapVisit = mapVisits.find((visit) => visit.active),
        ss = MapSessions.samplesForVisit(allSamples, activeMapVisit, now),
        old = ss[0],
        latest = ss[ss.length - 1];
      let base = ss.filter((s) => s.t >= now - 300000)[0];
      if (!base && latest && latest.t >= now - 300000) base = old;
      let rate = 0;
      if (
        base &&
        latest &&
        latest.t > base.t &&
        totalExp(latest) >= totalExp(base)
      )
        rate =
          (totalExp(latest) - totalExp(base)) / ((latest.t - base.t) / 3600000);
      if (state.level !== null) {
        q("#level").textContent = state.level;
        q("#classLabel").textContent = "CHARACTER TRACKING";
      } else q("#level").textContent = "—";
      if (q("#mapName"))
        q("#mapName").textContent = state.mapName || "Waiting for capture";
      updateMobSpawn();
      const gained =
        old && latest ? Math.max(0, totalExp(latest) - totalExp(old)) : 0;
      q("#gained").textContent = fmt(gained);
      q("#rate").textContent = rate ? fmt(rate) : "—";
      q("#pace").textContent = rate ? fmt(rate / 12) + " / 5m" : "—";
      q("#rateHint").textContent =
        ss.length < 2
          ? "Waiting for more samples"
          : "Recent EXP samples";
      if (ss.some((s) => s.estimated)) {
        if (rate) {
          q("#rate").textContent = "~" + fmt(rate);
          q("#pace").textContent = "~" + fmt(rate / 12) + " / 5m";
        }
        if (gained) q("#gained").textContent = "~" + fmt(gained);
        q("#rateHint").textContent = "Estimated from rounded HUD percentages";
      }
      const mesoSamples = (state.mesoSamples || [])
          .filter((s) =>
            Number.isSafeInteger(s.amount) &&
            (!Number.isFinite(state.startAt) || s.t >= state.startAt),
          )
          .sort((a, b) => a.t - b.t),
        latestMeso = mesoSamples.at(-1);
      const trackedPotionItems = readPotionInventory(storage, potionState),
        hasTrackedPotionInventory = trackedPotionItems.some(
          (item) =>
            !!PotionCosts.catalog[item?.potionType]?.group ||
            ["hp", "mp", "both"].includes(item?.group),
        ),
        inventoryTotals = (start, end) =>
          QuickslotSession.inventoryTotalsSince(trackedPotionItems, start, end),
        mesoStartAmount = Number.isSafeInteger(state.mesoStartAmount)
          ? state.mesoStartAmount
          : null,
        walletAmount = latestMeso && now - latestMeso.t <= 120000 ? latestMeso.amount : null,
        sessionStart = Number.isFinite(state.startAt)
          ? state.startAt
          : mesoSamples[0]?.t,
        potionTotals = latestMeso && Number.isFinite(sessionStart)
          ? inventoryTotals(sessionStart, latestMeso.t)
          : { startValue: null, endValue: null, known: false, configured: hasTrackedPotionInventory },
        currentTotal = walletAmount !== null && potionTotals.endKnown
          ? walletAmount + potionTotals.endValue
          : null,
        startingTotal = mesoStartAmount !== null && potionTotals.startKnown
          ? mesoStartAmount + potionTotals.startValue
          : null,
        netProfit = currentTotal !== null && startingTotal !== null
          ? currentTotal - startingTotal
          : null;
      if (q("#mesoAmount")) q("#mesoAmount").textContent = walletAmount === null ? "—" : fmt(walletAmount);
      if (q("#sessionTotal"))
        q("#sessionTotal").textContent = currentTotal === null ? "—" : fmt(currentTotal);
      if (q("#sessionTotalHint"))
        q("#sessionTotalHint").textContent = potionTotals.configured
          ? potionTotals.endKnown ? "Wallet + current potion inventory" : "Current potion inventory unavailable"
          : "Wallet only · no tracked potion inventory";
      if (q("#netProfit"))
        q("#netProfit").textContent = netProfit !== null
          ? (netProfit > 0 ? "+" : netProfit < 0 ? "−" : "") + fmt(Math.abs(netProfit))
          : "—";
      if (q("#netProfitHint"))
        q("#netProfitHint").textContent = netProfit === null
          ? currentTotal === null
            ? "Current total unavailable"
            : startingTotal === null
              ? "Session-start total unavailable"
              : "Session start or current total unavailable"
          : `Start ${fmt(startingTotal)} → current ${fmt(currentTotal)}`;
      if (q("#mesoHint"))
        q("#mesoHint").textContent = latestMeso && now - latestMeso.t > 120000
          ? "No recent meso read"
          : state.mesoStatus || "Keep inventory open to read mesos";
      const potionUsage = sessionPotionUsage(storage),
        useText = (value) => potionUsage.observed ? fmt(value) : "—";
      if (q("#hpPotsUsed")) q("#hpPotsUsed").textContent = useText(potionUsage.hp);
      if (q("#mpPotsUsed")) q("#mpPotsUsed").textContent = useText(potionUsage.mp);
      if (q("#bothPotsUsed")) q("#bothPotsUsed").textContent = useText(potionUsage.both);
      if (q("#potsRestocked")) q("#potsRestocked").textContent = useText(potionUsage.restocked);
      renderMapSessions(mapVisits, now, trackedPotionItems);
      renderDropNotices(now);
      const lvl = state.level,
        req = lvl ? required(lvl) : 0,
        expIn = latest ? latest.exp || 0 : 0,
        pct = req ? Math.max(0, Math.min(100, (expIn / req) * 100)) : 0;
      q("#progressFill").style.width = pct + "%";
      q("#percent").textContent = pct.toFixed(2) + "% to next level";
      q("#remaining").textContent = req
        ? fmt(Math.max(0, req - expIn)) + " EXP TO GO"
        : "— EXP TO GO";
      if (lvl >= 100) {
        q("#eta").textContent = "MAX LEVEL";
        q("#etaNote").textContent = "Level cap";
      } else if (req && rate > 0) {
        const ms = Math.max(0, ((req - expIn) / rate) * 3600000);
        q("#eta").textContent =
          ms < 60000
            ? "under 1 min"
            : ms < 3600000
              ? Math.round(ms / 60000) + " min"
              : Math.floor(ms / 3600000) +
                "h " +
                Math.round((ms % 3600000) / 60000) +
                "m";
        q("#etaNote").textContent = ss.some((s) => s.estimated)
          ? "at estimated pace"
          : "at current pace";
      } else {
        q("#eta").textContent = "—";
        q("#etaNote").textContent =
          ss.length < 2 ? "Need more data" : "No recent EXP gain";
      }
      if (q("#nextLevelEta")) {
        q("#nextLevelEta").textContent = q("#eta").textContent;
        q("#nextLevelEtaHint").textContent = q("#etaNote").textContent;
      }
      q("#shareGameBtn").disabled = !!getCapture()?.connecting;
      q("#shareGameBtn").classList.toggle("hidden", !!captureStream);
      q("#stopSharingBtn").classList.toggle("hidden", !captureStream);
      q("#sharePreview").classList.toggle("hidden", !captureStream);
      const downloadFrameButton = q("#downloadCurrentFrame");
      if (downloadFrameButton) downloadFrameButton.disabled = !captureStream;
      const pauseButton = q("#pauseSessionBtn");
      if (pauseButton) {
        pauseButton.classList.toggle("hidden", !captureStream);
        pauseButton.textContent = state.paused
          ? "Resume session"
          : "Pause session";
        pauseButton.setAttribute?.(
          "aria-pressed",
          String(Boolean(state.paused)),
        );
      }
      q("#sampleCount").textContent =
        ss.length + " sample" + (ss.length === 1 ? "" : "s");
      q("#liveState").textContent = state.paused
        ? "PAUSED"
        : state.running
          ? "TRACKING"
          : "READY";
      q("#sourceState").textContent = state.source || "NOT CONNECTED";
      q("#sourceState").style.color = state.source ? "var(--lime)" : "";
      const displayStart = activeMapVisit?.start ?? state.startAt;
      if (displayStart) {
        let sec = Math.floor((now - displayStart) / 1000);
        q("#sessionTime").textContent = [
          Math.floor(sec / 3600),
          Math.floor((sec % 3600) / 60),
          sec % 60,
        ]
          .map((n) => String(n).padStart(2, "0"))
          .join(":");
      }
      q("#lastSample").textContent = latest
        ? "LAST CAPTURE · " +
          new Date(latest.t).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          })
        : "NO CAPTURE YET";
      draw(ss);
      drawLog(ss);
      updateRateHint(ss);
    }
    function renderMapSessions(visits, now, potionItems = []) {
      const root = q("#mapSessions");
      if (!root) return;
      const signed = (value) => (value > 0 ? "+" : value < 0 ? "−" : "") + fmt(Math.abs(value)),
        duration = (ms) => {
          const minutes = Math.max(0, Math.floor(ms / 60000));
          return minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
        },
        rows = visits.map((visit) => {
          const elapsed = Math.max(0, Math.min(now, visit.end) - visit.start),
            xpRate = visit.expElapsed >= 30000 ? visit.expGain * 3600000 / visit.expElapsed : null,
            mesoRate = visit.mesoElapsed >= 60000 ? visit.mesoChange * 3600000 / visit.mesoElapsed : null,
            potionRates = visit.active
              ? QuickslotSession.costRatesForInterval(potionItems, visit.start, now, now)
              : null,
            stats = [
              ["EXP gained", visit.expSamples ? (visit.expEstimated ? "~" : "") + fmt(visit.expGain) : "—", ""],
              ["EXP / hour", xpRate === null ? "—" : (visit.expEstimated ? "~" : "") + fmt(xpRate), ""],
              ["Meso balance change", visit.mesoSamples ? signed(visit.mesoChange) : "—", ""],
              ["Mesos / hour", mesoRate === null ? "—" : signed(mesoRate), ""],
              ["Map time", duration(elapsed), ""],
            ];
          if (visit.active) {
            stats.push(
              ["HP potion cost / hour", potionRates?.hp === null || !potionRates ? "—" : fmt(potionRates.hp), "trailing 5 minutes"],
              ["MP potion cost / hour", potionRates?.mp === null || !potionRates ? "—" : fmt(potionRates.mp), "trailing 5 minutes"],
              ["HP + MP potion cost / hour", potionRates?.both === null || !potionRates ? "—" : fmt(potionRates.both), "trailing 5 minutes"],
            );
          }
          return { key: `${visit.start}:${visit.name}:${visit.active ? 1 : 0}`, name: visit.name, active: visit.active, stats };
        }),
        renderKey = JSON.stringify(rows);
      if (renderKey === lastMapSessionRenderKey) return;
      lastMapSessionRenderKey = renderKey;
      root.innerHTML = "";
      if (!rows.length) {
        const empty = document.createElement("p");
        empty.className = "subtle";
        empty.textContent = "Map stats appear after a map is recognized.";
        root.appendChild(empty);
        return;
      }
      for (const row of rows) {
        const section = document.createElement("section"),
          heading = document.createElement("div"),
          title = document.createElement("strong"),
          status = document.createElement("span"),
          grid = document.createElement("div");
        section.className = "map-session";
        section.style.cssText = "padding:12px 0;border-top:1px solid var(--line)";
        heading.className = "map-session-head";
        heading.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px";
        title.textContent = row.name;
        status.className = "tag";
        status.textContent = row.active ? "CURRENT MAP" : "MAP VISIT";
        heading.appendChild(title);
        heading.appendChild(status);
        grid.className = "map-session-grid";
        grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(115px,1fr));gap:8px;margin-top:10px";
        const addStat = (label, value, hint = "") => {
            const item = document.createElement("div"), key = document.createElement("div"), val = document.createElement("div");
            item.className = "stat";
            item.style.minHeight = "72px";
            key.className = "k";
            key.textContent = label;
            val.className = "v";
            val.textContent = value;
            item.dataset.stat = label;
            item.append(key, val);
            if (hint) {
              const note = document.createElement("div");
              note.className = "hint";
              note.textContent = hint;
              item.appendChild(note);
            }
            grid.appendChild(item);
          };
        for (const [label, value, hint] of row.stats) addStat(label, value, hint);
        section.appendChild(heading);
        section.appendChild(grid);
        root.appendChild(section);
      }
    }
    function renderDropNotices(now) {
      const root = q("#dropNotices"),
        count = q("#dropNoticeCount"),
        notices = Array.isArray(state.dropNotices) ? state.dropNotices : [];
      if (count) count.textContent = notices.length.toLocaleString("en-US");
      if (!root) return;
      const visible = notices.slice(-12).reverse(),
        renderKey = JSON.stringify(visible.map((notice) => [notice.t, notice.text, notice.map || null]));
      if (renderKey === lastDropNoticeRenderKey) return;
      lastDropNoticeRenderKey = renderKey;
      root.innerHTML = "";
      if (!notices.length) {
        const empty = document.createElement("p");
        empty.className = "subtle";
        empty.textContent = "Saved notices remain available.";
        root.appendChild(empty);
        return;
      }
      for (const notice of visible) {
        const row = document.createElement("div"),
          time = document.createElement("span"),
          text = document.createElement("strong"),
          map = document.createElement("span");
        row.style.cssText = "display:grid;grid-template-columns:76px minmax(0,1fr) auto;gap:10px;align-items:baseline;padding:7px 0;border-top:1px solid var(--line);font-size:11px";
        time.className = "subtle";
        time.textContent = new Date(notice.t).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        text.textContent = notice.text;
        map.className = "subtle";
        map.textContent = notice.map || "Unknown map";
        row.append(time, text, map);
        root.appendChild(row);
      }
    }
    function updateRateHint(ss = samples()) {
      const captureStream = getCapture()?.stream;
      const status = q("#trackingStatus"),
        kind = status?.dataset?.state;
      let text;
      if (kind === "error" || kind === "waiting") text = status.textContent;
      else if (!ss.length)
        text = captureStream
          ? "Waiting for the first accepted reading"
          : "Share your game window to start";
      else if (ss.length === 1)
        text = captureStream
          ? "1 reading saved · waiting for the next capture"
          : "Resume sharing to collect another reading";
      else
        text = ss.some((s) => s.estimated)
          ? "Estimated from rounded HUD percentages"
          : "Recent EXP samples";
      q("#rateHint").textContent = text;
    }
    function draw(ss) {
      const key =
        ss.length +
        ":" +
        ss[0]?.t +
        ":" +
        ss.at(-1)?.t +
        ":" +
        ss.at(-1)?.exp +
        ":" +
        ss.at(-1)?.level;
      if (draw.lastKey === key) return;
      draw.lastKey = key;
      const g = q("#chartContent");
      g.innerHTML = "";
      if (ss.length < 2) {
        g.innerHTML =
          '<text class="empty" x="350" y="88" text-anchor="middle">Your EXP curve will appear after a couple of captures</text>';
        return;
      }
      let vals = ss.map(totalExp),
        min = Math.min(...vals),
        max = Math.max(...vals);
      if (max === min) max = min + 1;
      const x = (i) => 30 + (i / (ss.length - 1)) * 650,
        y = (v) => 142 - ((v - min) / (max - min)) * 112;
      for (let k = 0; k < 4; k++) {
        let yy = 30 + k * 37;
        g.insertAdjacentHTML(
          "beforeend",
          `<line class="gridline" x1="30" y1="${yy}" x2="690" y2="${yy}"/>`,
        );
      }
      let path = ss
          .map((s, i) => (i ? "L" : "M") + x(i) + " " + y(totalExp(s)))
          .join(" "),
        area = path + ` L 680 148 L 30 148 Z`;
      g.insertAdjacentHTML(
        "beforeend",
        `<path class="area" d="${area}"/><path class="line" d="${path}"/><circle class="dot" cx="${x(ss.length - 1)}" cy="${y(vals.at(-1))}" r="4"/><text x="30" y="164">${new Date(ss[0].t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</text><text x="690" y="164" text-anchor="end">${new Date(ss.at(-1).t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</text>`,
      );
    }
    function drawLog(ss) {
      const key = ss
        .slice(-4)
        .map(
          (s) => s.t + ":" + s.level + ":" + s.exp + ":" + Boolean(s.estimated),
        )
        .join("|");
      if (drawLog.lastKey === key) return;
      drawLog.lastKey = key;
      q("#logList").innerHTML =
        ss
          .slice(-4)
          .reverse()
          .map(
            (s) =>
              `<div class="log-item"><span>${new Date(s.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span><b>Lv. ${s.level} · ${s.estimated ? "≈ " : ""}${fmt(s.exp)} EXP</b><span>capture</span></div>`,
          )
          .join("") ||
        '<div class="log-item"><span>—</span><b>No captures yet</b><span>—</span></div>';
    }
    function notice(s) {
      q("#notice").textContent = s;
      q("#notice").classList.add("show");
      setTimeout(() => q("#notice").classList.remove("show"), 4500);
    }

    function beginRegionSelection(name) {
      if (name !== "meso" && state.calibration.auto !== false)
        updateState({ calibration: { ...currentRegions(), auto: false } });
      selecting = selecting === name ? null : name;
      document.body.classList.toggle("meso-selecting", selecting === "meso");
      dragStart = dragCurrent = null;
      updateRegionStatus();
      drawRegions();
    }

    function updateRegionStatus() {
      const automatic = state.calibration?.auto !== false;
      const regions = currentRegions(),
        l = regions?.level,
        e = regions?.exp;
      q("#regionStatus").textContent =
        `${automatic ? "Auto regions" : "Custom regions"} · Level ${l ? "ready" : "unset"} · EXP ${e ? "ready" : "unset"} · Meso ${state.mesoAnchor ? "aligned" : "automatic scan"}${selecting ? ` · Drag to select ${selecting}${selecting === "meso" ? " the full white amount field (optional override)" : ""}` : ""}`;
      q("#pickLevel")?.classList.toggle("active", selecting === "level");
      q("#pickExp")?.classList.toggle("active", selecting === "exp");
      q("#pickMeso")?.classList.toggle("active", selecting === "meso");
    }
    function drawRegions() {
      if (!debug && selecting !== "meso") return;
      const canvas = q("#frameCanvas"),
        img = q("#latestFrame");
      if (!canvas || !img || !img.naturalWidth) return;
      const ctx = canvas.getContext("2d");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const colors = { level: "#c7f36b", exp: "#a995ff", meso: "#ffd479" };
      const regions = currentRegions(img);
      for (const name of debug ? ["level", "exp", "meso"] : ["meso"]) {
        const r = name === "meso" ? state.mesoRegion : regions[name];
        if (!r) continue;
        const x = r.x * canvas.width,
          y = r.y * canvas.height,
          w = r.w * canvas.width,
          h = r.h * canvas.height;
        ctx.fillStyle = colors[name] + "22";
        ctx.strokeStyle = colors[name];
        ctx.lineWidth = Math.max(3, canvas.width / 600);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.font = `bold ${Math.max(18, canvas.width / 55)}px sans-serif`;
        ctx.fillStyle = colors[name];
        ctx.fillText(
          name === "level" ? "LEVEL" : name === "exp" ? "EXP" : "MESO TOTAL",
          x + 4,
          Math.max(18, y - 5),
        );
      }
      if (dragStart && dragCurrent && selecting) {
        const x = Math.min(dragStart.x, dragCurrent.x) * canvas.width,
          y = Math.min(dragStart.y, dragCurrent.y) * canvas.height,
          w = Math.abs(dragStart.x - dragCurrent.x) * canvas.width,
          h = Math.abs(dragStart.y - dragCurrent.y) * canvas.height;
        ctx.strokeStyle = colors[selecting];
        ctx.lineWidth = Math.max(3, canvas.width / 600);
        ctx.setLineDash([10, 6]);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
      }
    }

    function output(text) {
      q("#ocrOutput").textContent = text;
    }
    function appendOutput(text) {
      q("#ocrOutput").textContent += "\n" + text;
    }
    function status(kind, text) {
      const el = q("#trackingStatus");
      if (el) {
        el.dataset.state = kind;
        el.textContent = text;
      }
      updateRateHint();
    }
    function renderReading(result, levelResult, expResult, readAt) {
      const {
        levelMatch,
        expToken,
        pctToken,
        exp,
        pct,
        confidence,
        requiredExp,
        computedPct,
        levelResolution,
        valid,
        rejectionReason,
      } = result;
      output(
        `Level OCR: ${levelMatch?.[0] || "not found"} · EXP OCR: ${expToken || (expResult.percentageOnly ? "~" + fmt(exp) : "not found")}${pctToken ? ` (${pctToken}%)` : ""} · confidence ${confidence}%` +
          (pct !== null && requiredExp
            ? ` · calculated ${computedPct.toFixed(2)}%`
            : "") +
          (levelResolution.source === "exp" ? " · level from EXP" : "") +
          (expResult.percentageOnly ? " · EXP estimated from percentage" : "") +
          (valid ? " · accepted" : " · needs review") +
          "\nRaw level: " +
          levelResult.data.text.trim() +
          " | EXP glyphs: " +
          expResult.data.text.trim(),
      );
      status(
        valid ? "ok" : "waiting",
        valid
          ? "Tracking · Last read " + new Date(readAt).toLocaleTimeString()
          : rejectionReason,
      );
    }
    function saved(t) {
      appendOutput("Saved " + new Date(t).toLocaleTimeString() + " sample.");
    }
    function reading(active) {
      q("#readFrame").disabled = active;
      if (active)
        output("Reading locally (first fallback may download OCR files)…");
    }
    function captureError(stage, error) {
      const detail = error?.message || String(error);
      status(
        "error",
        "Could not read the shared window · " + stage + ": " + detail,
      );
      output("Capture failed during " + stage + ": " + detail);
    }
    function timing(ms, count) {
      appendOutput(
        "Capture + OCR: " +
          (ms / 1000).toFixed(2) +
          " s (" +
          count +
          " frame" +
          (count === 1 ? "" : "s") +
          ")",
      );
    }
    function showExpPreview(pixels) {
      showCropPreview("expCropPreview", pixels);
    }
    function showCropPreview(id, pixels) {
      const img = q("#" + id), status = q("#" + id + "Status");
      if (!img || !status) return;
      if (!pixels?.data || !pixels.width || !pixels.height) {
        img.removeAttribute("src");
        status.textContent = "No crop found";
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      canvas.getContext("2d").putImageData(
        new window.ImageData(pixels.data, pixels.width, pixels.height), 0, 0,
      );
      img.src = canvas.toDataURL();
      status.textContent = pixels.width + " × " + pixels.height + " px";
      img.dataset.cropSize = pixels.width + " × " + pixels.height + " px";
      canvas.width = 0;
      canvas.height = 0;
    }
    function showMapStatus(text) {
      const img = q("#mapCropPreview"), status = q("#mapCropPreviewStatus");
      if (!status) return;
      const size = img?.dataset?.cropSize;
      status.textContent = [size, text].filter(Boolean).join(" · ");
    }
    async function previewFrame(frame, cancelled = () => false) {
      const image = q("#latestFrame"),
        blob = await new Promise((resolve) =>
          frame.toBlob(resolve, "image/png"),
        );
      if (!blob || cancelled()) return;
      frame._pngBlob = blob;
      const url = window.URL.createObjectURL(blob),
        prior = image.dataset.url;
      try {
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = reject;
          image.src = url;
        });
      } catch (error) {
        window.URL.revokeObjectURL(url);
        throw error;
      }
      if (prior) window.URL.revokeObjectURL(prior);
      image.dataset.url = url;
      if (cancelled()) return;
      if (frame._hudRegions) {
        image._autoRegions = frame._hudRegions;
        image._autoRegionSource = image.src;
        image._trackedHud = {
          ...frame._hudRegions,
          width: frame.width,
          height: frame.height,
        };
      }
      image.classList.remove("hidden");
      q("#frameStage").style.display = "inline-block";
      q("#frameEmpty").classList.add("hidden");
      q("#frameStatus").textContent =
        "CAPTURE · " + new Date(frame._capturedAt).toLocaleTimeString();
      drawRegions();
      updateRegionStatus();
    }
    function bindCalibration() {
      q("#pickLevel")?.addEventListener("click", () =>
        beginRegionSelection("level"),
      );
      q("#pickExp")?.addEventListener("click", () =>
        beginRegionSelection("exp"),
      );
      q("#pickMeso")?.addEventListener("click", () =>
        beginRegionSelection("meso"),
      );
      q("#setMesoRegion")?.addEventListener("click", () =>
        beginRegionSelection("meso"),
      );
      q("#clearMeso")?.addEventListener("click", () => {
        updateState({ mesoRegion: null, mesoAnchor: null });
        selecting = dragStart = dragCurrent = null;
        document.body.classList.remove("meso-selecting");
        updateRegionStatus();
        drawRegions();
      });
      q("#clearRegions")?.addEventListener("click", () => {
        updateState({ calibration: { level: null, exp: null, auto: true } });
        selecting = dragStart = dragCurrent = null;
        recognition.reset();
        updateRegionStatus();
        drawRegions();
      });
      const canvas = q("#frameCanvas");
      if (!canvas) return;
      const position = (e) => {
        const r = canvas.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
        };
      };
      canvas.addEventListener("pointerdown", (e) => {
        if (!selecting) return;
        dragStart = position(e);
        dragCurrent = dragStart;
        canvas.setPointerCapture(e.pointerId);
        drawRegions();
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!dragStart) return;
        dragCurrent = position(e);
        drawRegions();
      });
      canvas.addEventListener("pointerup", (e) => {
        if (!dragStart || !selecting) return;
        dragCurrent = position(e);
        const x = Math.min(dragStart.x, dragCurrent.x),
          y = Math.min(dragStart.y, dragCurrent.y),
          w = Math.abs(dragStart.x - dragCurrent.x),
          h = Math.abs(dragStart.y - dragCurrent.y);
        let statePatch = null;
        if (w > 0.005 && h > 0.005) {
          if (selecting === "meso") {
            const region = { x, y, w, h };
            let anchor = null;
            try {
              const image = q("#latestFrame"),
                pixelsCanvas = document.createElement("canvas");
              pixelsCanvas.width = image.naturalWidth;
              pixelsCanvas.height = image.naturalHeight;
              const ctx = pixelsCanvas.getContext("2d", { willReadFrequently: true });
              ctx.drawImage(image, 0, 0);
              anchor = localOcr?.createMesoAnchor(
                ctx.getImageData(0, 0, pixelsCanvas.width, pixelsCanvas.height),
                region,
              ) || null;
              pixelsCanvas.width = 0;
              pixelsCanvas.height = 0;
            } catch {}
            statePatch = {
              mesoRegion: region,
              mesoAnchor: anchor,
              mesoStatus: anchor
              ? "Inventory anchor saved · aligning total automatically"
              : "Manual amount area saved · automatic inventory scan remains available",
            };
          }
          else statePatch = { calibration: { ...state.calibration, [selecting]: { x, y, w, h } } };
        }
        selecting = dragStart = dragCurrent = null;
        document.body.classList.remove("meso-selecting");
        if (statePatch) updateState(statePatch);
        updateRegionStatus();
        drawRegions();
      });
    }
    function dispose() {
      if (mobSpawnTimer !== null) window.clearInterval(mobSpawnTimer);
      mobSpawnTimer = null;
      const image = q("#latestFrame");
      if (image?.dataset?.url) {
        window.URL.revokeObjectURL(image.dataset.url);
        delete image.dataset.url;
      }
    }
    mobSpawnTimer = window.setInterval(updateMobSpawn, 1000);
    return {
      update,
      updateRateHint,
      status,
      output,
      appendOutput,
      renderReading,
      saved,
      reading,
      captureError,
      timing,
      showExpPreview,
      showLevelPreview: (pixels) => showCropPreview("levelCropPreview", pixels),
      showMesoPreview: (pixels) => showCropPreview("mesoCropPreview", pixels),
      showMapPreview: (pixels) => showCropPreview("mapCropPreview", pixels),
      showMapStatus,
      previewFrame,
      notice,
      bindCalibration,
      updateRegionStatus,
      drawRegions,
      dispose,
      isAutomatic: () => q("#autoOcr").checked,
    };
  }
  return { create, readPotionInventory, sessionPotionUsage };
});
