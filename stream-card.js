(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports
      ? require("./potion-costs")
      : root.MaplePotionCosts,
    typeof module === "object" && module.exports
      ? require("./map-sessions")
      : root.MapleMapSessions,
    typeof module === "object" && module.exports
      ? require("./quickslot-session")
      : root.MapleQuickslotSession,
      typeof module === "object" && module.exports
        ? require("./mob-spawn")
        : root.MapleMobSpawn,
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MapleStreamCard = api;
})(typeof window === "undefined" ? globalThis : window, function (PotionCosts, MapSessions, QuickslotSession, MobSpawn) {
  const FA_ALERT_KEY = "maple-track-fa-ready-alert-v1",
    FA_VISUAL_TINT_KEY = "maple-track-fa-ready-visual-tint-v1";
  function currentMapVisit(state, now, totalExp) {
    return MapSessions.create(state, now, totalExp).find((visit) => visit.active) || null;
  }
  function samplesForVisit(samples, visit, now) {
    return MapSessions.samplesForVisit(samples, visit, now);
  }
  function metrics(state, now, required, totalExp, visit = null) {
    const samples = samplesForVisit(Array.isArray(state.samples) ? state.samples : [], visit, now)
        .filter(
          (s) =>
            Number.isInteger(s.level) &&
            s.level >= 1 &&
            s.level <= 100 &&
            Number.isFinite(s.exp) &&
            s.exp >= 0 &&
            Number.isFinite(s.t) &&
            s.t <= now,
        )
        .sort((a, b) => a.t - b.t),
      latest = samples.at(-1),
      base = samples.find((s) => s.t >= now - 300000);
    const level = latest?.level ?? state.level,
      need = required(level),
      exp = latest?.exp || 0;
    const rate =
      base && latest && latest.t > base.t
        ? Math.max(
            0,
            (totalExp(latest) - totalExp(base)) /
              ((latest.t - base.t) / 3600000),
          )
        : 0;
    const remaining =
      need > 0 && rate > 0
        ? Math.max(0, ((need - exp) / rate) * 3600000)
        : null;
    const eta =
      level === 100
        ? "MAX LEVEL"
        : remaining === null
          ? "Waiting for EXP"
          : remaining < 60000
            ? "Under 1 min"
            : remaining < 3600000
              ? Math.round(remaining / 60000) + " min"
              : Math.floor(remaining / 3600000) +
                "h " +
                Math.floor((remaining % 3600000) / 60000) +
                "m";
    return {
      level:
        Number.isInteger(level) && level >= 1 && level <= 100
          ? String(level)
          : "—",
      rate: rate
        ? (base?.estimated || latest?.estimated ? "~" : "") +
          Math.round(rate).toLocaleString("en-US")
        : "—",
      percent: need ? Math.max(0, Math.min(100, (exp / need) * 100)) : 0,
      eta,
      status:
        !state.updatedAt || now - state.updatedAt > 20000
          ? "TRACKER OFFLINE"
          : state.running
            ? "TRACKING"
            : "PAUSED",
    };
  }
  function splitCombinedPotionCosts(items, rates) {
    const groups = new Set((Array.isArray(items) ? items : []).map(
      (item) => PotionCosts.catalog[item?.potionType]?.group || item?.group,
    ));
    const hasBoth = groups.has("both"),
      hasHp = groups.has("hp"),
      hasMp = groups.has("mp");
    const sum = (group, hasGroup) => {
      if (!hasGroup && !hasBoth) return null;
      if ((hasGroup && rates[group] === null) || (hasBoth && rates.both === null))
        return null;
      return (hasGroup ? rates[group] : 0) + (hasBoth ? rates.both / 2 : 0);
    };
    return { hp: sum("hp", hasHp), mp: sum("mp", hasMp) };
  }
  function potionCostRates(state, now, visit = null, storage = null) {
    if (!visit) {
      const costs = PotionCosts.metrics(state, now);
      return splitCombinedPotionCosts(state?.items, costs);
    }
    const key = state?.inventoryKey,
      fresh = state?.enabled === true && Number.isFinite(state.updatedAt) &&
        state.updatedAt <= now && now - state.updatedAt <= 25000 &&
        Array.isArray(QuickslotSession?.STORE_KEYS) && QuickslotSession.STORE_KEYS.includes(key);
    let items = [];
    if (fresh) {
      try {
        items = JSON.parse(storage?.getItem(key) || "{}").items || [];
      } catch {}
    }
    const rates = fresh
      ? QuickslotSession.costRatesForInterval(items, visit.start, now, now)
      : { hp: null, mp: null, both: null };
    return splitCombinedPotionCosts(items, rates);
  }
  function mesoMetrics(state, now, visit = null) {
    const samples = samplesForVisit(Array.isArray(state.mesoSamples) ? state.mesoSamples : [], visit, now)
        .filter((s) => Number.isSafeInteger(s.amount) && s.amount >= 0 && Number.isFinite(s.t) && s.t <= now)
        .sort((a, b) => a.t - b.t),
      latest = samples.at(-1),
      base = samples.find((s) => s.t >= now - 300000),
      elapsed = latest && base ? latest.t - base.t : 0,
      rate = elapsed >= 60000 ? ((latest.amount - base.amount) * 3600000) / elapsed : null;
    return {
      amount: latest && now - latest.t <= 120000 ? latest.amount.toLocaleString("en-US") : "—",
      rate: rate === null || !latest || now - latest.t > 120000
        ? "—"
        : (rate > 0 ? "+" : rate < 0 ? "−" : "") + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(Math.round(Math.abs(rate))),
      rateValue: rate === null || !latest || now - latest.t > 120000 ? null : rate,
    };
  }
  // Normalize adjacent readings to thirty seconds; gaps stay empty rather than implying steady gains.
  function graph(state, now, totalExp, visit = null) {
    const samples = samplesForVisit(Array.isArray(state.samples) ? state.samples : [], visit, now)
        .filter(
          (s) =>
            Number.isFinite(s.t) &&
            s.t <= now &&
            Number.isInteger(s.level) &&
            s.level >= 1 &&
            s.level <= 100 &&
            Number.isFinite(s.exp) &&
            s.exp >= 0,
        )
        .sort((a, b) => a.t - b.t),
      points = [];
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1],
        b = samples[i],
        dt = b.t - a.t,
        gain = totalExp(b) - totalExp(a);
      if (b.t < now - 300000 || dt <= 0 || dt > 45000 || gain < 0) continue;
      points.push({
        t: b.t,
        value: (gain * 30000) / dt,
        estimated: !!(a.estimated || b.estimated),
      });
    }
    const peak = Math.max(1, ...points.map((p) => p.value)),
      step = 10 ** Math.floor(Math.log10(peak)),
      max = Math.ceil(peak / step) * step;
    let previous = null;
    const path = points
      .map((p) => {
        const x = Math.max(0, Math.min(300, (p.t - (now - 300000)) / 1000)),
          y = 68 - (p.value / max) * 62,
          move = !previous || p.t - previous.t > 45000;
        previous = p;
        return (move ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1);
      })
      .join(" ");
    return { path, max, points, estimated: points.some((p) => p.estimated) };
  }
  function mount({
    document,
    window,
    storage,
    key,
    required,
    totalExp,
    now = Date.now,
  }) {
    document.title = "Maple Track · Stream card";
    document.body.classList.remove("dashboard");
    document.body.classList.add("stream-card");
    const params = new URLSearchParams(window.location?.search || ""),
      bottomPanel = params.get("bottom") === "1" || params.get("side") === "1",
      stageWidth = bottomPanel ? 600 : 357,
      stageHeight = bottomPanel ? 100 : 410;
    document.body.classList.toggle("stream-bottom-panel", bottomPanel);
    document.querySelector(".app").innerHTML = `
      <div class="stream-card-viewport">
      <div class="stream-card-stage">
      <section class="stream-panel" aria-label="Maple Track live stream card">
        <header><span>MAPLE TRACK</span><span id="cardStatus" class="stream-status" data-state="offline" role="img" aria-label="Tracker connecting" title="Tracker connecting">CONNECTING</span></header>
        <div class="stream-column stream-primary-column">
        <div class="stream-values">
          <div><span>LEVEL</span><strong id="cardLevel">—</strong></div>
          <div><span>EXP / HOUR</span><strong id="cardRate">—</strong></div>
        </div>
        <div class="stream-progress"><i id="cardFill"></i></div>
        <footer><span id="cardPercent">0.00%</span><span id="cardEta">Waiting for EXP</span></footer>
        </div>
        <div class="stream-column stream-rates-column">
        <div class="stream-map-name"><span id="cardMapName"></span><span id="cardMobSpawn" title="7.5-second cycle, synchronized to confirmed minimap monster markers">MOB · WAITING</span></div>
        <div class="stream-metric-heading"><span>CURRENT MAP RATES</span><span>TRAILING 5 MIN</span></div>
        <div class="stream-metrics-line">
          <div><span>HP COST / HR</span><strong id="cardHpPotionCost" title="Map HP potion cost per hour, based on the last 5 minutes. Combined HP/MP cost is split evenly.">—</strong></div>
          <div><span>MP COST / HR</span><strong id="cardMpPotionCost" title="Map MP potion cost per hour, based on the last 5 minutes. Combined HP/MP cost is split evenly.">—</strong></div>
          <div><span>MESO CHANGE / HR</span><strong id="cardMesoRate" title="Map mesos per hour, extrapolated from the last 5 minutes.">—</strong></div>
        </div>
        </div>
        <div class="stream-column stream-chart-column">
        <div class="stream-chart">
          <div class="stream-chart-label"><span>EXP GAIN / 30 SEC</span><span id="cardGraphPeak">—</span></div>
          <svg viewBox="0 0 342 76" role="img" aria-label="EXP gained per thirty seconds over the last five minutes">
            <g fill="#93949f" font-size="8" font-family="monospace" text-anchor="end">
              <text id="cardAxisTop" x="35" y="9">1</text><text id="cardAxisMid" x="35" y="40">0.5</text><text x="35" y="71">0</text>
            </g>
            <g transform="translate(42 0)">
              <path d="M0,6H300M0,37H300M0,68H300M0,6V68" stroke="#34353e" stroke-width="0.7" fill="none"/>
              <path id="cardGraph" fill="none" stroke="#c7f36b" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
            </g>
          </svg>
          <span id="cardGraphHint">Waiting for readings</span>
        </div>
        </div>
      </section>
      </div>
      </div>`;
    const stage = document.querySelector(".stream-card-stage"),
      hostWindow = window.parent && window.parent !== window ? window.parent : window,
      fitStage = () => {
        // A PiP iframe can have a layout viewport wider than its visible window.
        // Fit against the containing PiP window and place the stage in that viewport.
        const hostDocument = hostWindow.document,
          width = hostDocument?.documentElement?.clientWidth || hostWindow.innerWidth || window.innerWidth,
          height = hostDocument?.documentElement?.clientHeight || hostWindow.innerHeight || window.innerHeight;
        const scale = Math.max(0.1, Math.min(width / stageWidth, height / stageHeight));
        stage.style.left = `${Math.max(0, (width - stageWidth * scale) / 2)}px`;
        stage.style.top = `${bottomPanel
          ? Math.max(0, height - stageHeight * scale)
          : Math.max(0, (height - stageHeight * scale) / 2)}px`;
        stage.style.width = `${stageWidth}px`;
        stage.style.height = `${stageHeight}px`;
        stage.style.transform = `scale(${scale})`;
      };
    window.addEventListener("resize", fitStage);
    if (hostWindow !== window) hostWindow.addEventListener("resize", fitStage);
    fitStage();
    const q = (id) => document.querySelector(id);
    function render() {
      let state = {};
      try {
        state = JSON.parse(storage.getItem(key) || "{}") || {};
      } catch {}
      let potionState = {};
      try {
        potionState = JSON.parse(storage.getItem(PotionCosts.KEY) || "{}") || {};
      } catch {}
      let faAlert = null,
        visualTint = null;
      try {
        faAlert = JSON.parse(storage.getItem(FA_ALERT_KEY) || "null");
        visualTint = storage.getItem(FA_VISUAL_TINT_KEY);
      } catch {}
      document.body.classList.toggle(
        "stream-fa-ready",
        bottomPanel && visualTint !== "false" && faAlert?.phase === "ready" && faAlert?.alerted === true,
      );
      const time = now(),
        visit = currentMapVisit(state, time, totalExp) || {
          start: Number.POSITIVE_INFINITY,
          end: time,
          active: false,
        },
        potionCosts = potionCostRates(potionState, time, visit, storage),
        compact = (value) => value === null || value === undefined
          ? "—"
          : Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(Math.round(value));
      q("#cardHpPotionCost").textContent = compact(potionCosts.hp);
      q("#cardMpPotionCost").textContent = compact(potionCosts.mp);
      q("#cardMesoRate").textContent = mesoMetrics(state, time, visit).rate;
      const m = metrics(state, time, required, totalExp, visit);
      q("#cardLevel").textContent = m.level;
      q("#cardRate").textContent = m.rate;
      q("#cardPercent").textContent = m.percent.toFixed(2) + "%";
      q("#cardFill").style.width = m.percent + "%";
      q("#cardEta").textContent =
        m.eta === "MAX LEVEL" ? m.eta : "Level up · " + m.eta;
      const status = q("#cardStatus");
      status.setAttribute("data-state", m.status === "TRACKING"
        ? "online"
        : m.status === "PAUSED"
          ? "paused"
          : "offline");
      const statusLabel = m.status === "TRACKING"
        ? "Tracker online"
        : m.status === "PAUSED"
          ? "Tracker paused"
          : "Tracker offline";
      status.setAttribute("aria-label", statusLabel);
      status.setAttribute("title", statusLabel);
      status.textContent = m.status;
      q("#cardMapName").textContent = state.mapName
        ? "MAP · " + state.mapName
        : "MAP · SEARCHING FOR MAP";
      const spawnEstimate = MobSpawn.read(storage, time);
      q("#cardMobSpawn").textContent = "MOB · " + MobSpawn.label(spawnEstimate);
      const g = graph(state, time, totalExp, visit);
      q("#cardGraph").setAttribute("d", g.path);
      const axis = (n) =>
        Intl.NumberFormat("en-US", {
          notation: "compact",
          maximumFractionDigits: 1,
        }).format(n);
      q("#cardAxisTop").textContent = axis(g.max);
      q("#cardAxisMid").textContent = axis(g.max / 2);
      q("#cardGraphPeak").textContent = g.points.length
        ? (g.estimated ? "~" : "") +
          Math.ceil(g.max).toLocaleString("en-US") +
          " peak"
        : "—";
      q("#cardGraphHint").textContent = g.points.length
        ? g.estimated
          ? "Estimated from percentage"
          : ""
        : "Waiting for two readings";
    }
    const onStorage = (event) => {
      if (
        event.key === key ||
        event.key === MobSpawn.KEY ||
        event.key === PotionCosts.KEY ||
        event.key === FA_ALERT_KEY ||
        event.key === FA_VISUAL_TINT_KEY ||
        event.key === null
      )
        render();
    };
    window.addEventListener("storage", onStorage);
    const timer = window.setInterval(render, 5000);
    window.addEventListener(
      "pagehide",
      () => {
        window.clearInterval(timer);
        window.removeEventListener("storage", onStorage);
        window.removeEventListener("resize", fitStage);
        if (hostWindow !== window) hostWindow.removeEventListener("resize", fitStage);
      },
      { once: true },
    );
    render();
  }
  return { metrics, mesoMetrics, potionCostRates, splitCombinedPotionCosts, graph, mount };
});
