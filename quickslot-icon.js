(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MapleQuickslotIcon = factory();
})(typeof window === "undefined" ? globalThis : window, function () {
  "use strict";

  // Only call a slot empty when its icon's center is uniformly the pale empty
  // cell background. The quantity and key label areas are deliberately left
  // out. Uncertain, gray, or covered icons return false and keep the mapping.
  function clearlyEmpty(image, box) {
    if (
      !image?.data ||
      !box ||
      !Number.isFinite(box.x) ||
      !Number.isFinite(box.y) ||
      !Number.isFinite(box.w) ||
      !Number.isFinite(box.h) ||
      box.w < 12 ||
      box.h < 12
    )
      return false;
    const x0 = Math.max(0, Math.floor(box.x + box.w * 0.16)),
      x1 = Math.min(image.width, Math.ceil(box.x + box.w * 0.84)),
      y0 = Math.max(0, Math.floor(box.y + box.h * 0.28)),
      y1 = Math.min(image.height, Math.ceil(box.y + box.h * 0.7));
    if (x1 - x0 < 5 || y1 - y0 < 5) return false;
    let count = 0,
      sum = 0,
      squares = 0,
      chromatic = 0,
      edges = 0;
    const lumaAt = (x, y) => {
      const i = (y * image.width + x) * 4,
        r = image.data[i],
        g = image.data[i + 1],
        b = image.data[i + 2];
      return 0.299 * r + 0.587 * g + 0.114 * b;
    };
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = (y * image.width + x) * 4,
          r = image.data[i],
          g = image.data[i + 1],
          b = image.data[i + 2];
        if (Math.max(r, g, b) - Math.min(r, g, b) > 40) chromatic++;
        const value = lumaAt(x, y);
        sum += value;
        squares += value * value;
        count++;
        if (x > x0 && Math.abs(value - lumaAt(x - 1, y)) > 22) edges++;
      }
    if (!count) return false;
    const mean = sum / count,
      deviation = Math.sqrt(Math.max(0, squares / count - mean * mean));
    return (
      mean >= 215 &&
      mean <= 253 &&
      deviation <= 17 &&
      chromatic / count <= 0.025 &&
      edges / count <= 0.065
    );
  }

  // Conservatively classify the common, visually distinct potion colors.
  // Unknown colors and ambiguous warm/red mixtures stay unassigned instead
  // of silently giving the session an incorrect item price or HP/MP group.
  function classifyPotionType(image, box) {
    if (!image?.data || !box || image.width <= 0 || image.height <= 0) return null;
    const x0 = Math.max(0, Math.floor(box.x + box.w * 0.18)),
      x1 = Math.min(image.width, Math.ceil(box.x + box.w * 0.82)),
      y0 = Math.max(0, Math.floor(box.y + box.h * 0.18)),
      y1 = Math.min(image.height, Math.ceil(box.y + box.h * 0.70)),
      counts = { red: 0, orange: 0, lemon: 0, blue: 0, meat: 0 };
    let total = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const p = (y * image.width + x) * 4,
          r = image.data[p] / 255,
          g = image.data[p + 1] / 255,
          b = image.data[p + 2] / 255,
          max = Math.max(r, g, b),
          min = Math.min(r, g, b),
          delta = max - min;
        total++;
        if (delta < 0.12 || max < 0.18) continue;
        let hue = 0;
        if (delta) {
          if (max === r) hue = 60 * (((g - b) / delta) % 6);
          else if (max === g) hue = 60 * ((b - r) / delta + 2);
          else hue = 60 * ((r - g) / delta + 4);
        }
        if (hue < 0) hue += 360;
        const value = max;
        if ((hue < 13 || hue >= 350) && delta > 0.28) counts.red++;
        else if (hue >= 13 && hue < 43 && delta > 0.25) {
          if (value < 0.52) counts.meat++;
          else counts.orange++;
        } else if (hue >= 43 && hue < 75 && delta > 0.25) counts.lemon++;
        else if (hue >= 190 && hue < 255 && delta > 0.28) counts.blue++;
      }
    if (!total) return null;
    const ratios = Object.fromEntries(
        Object.entries(counts).map(([name, count]) => [name, count / total]),
      ),
      candidates = ["red", "orange", "lemon", "blue", "meat"]
        .map((name) => ({ name, ratio: ratios[name] }))
        .sort((a, b) => b.ratio - a.ratio),
      best = candidates[0],
      next = candidates[1];
    if (!best || best.ratio < 0.20 || best.ratio - next.ratio < 0.07) return null;
    if (best.name === "meat" && ratios.meat >= 0.16) return "meat";
    if (best.name === "orange" && ratios.orange >= 0.22 && ratios.red < ratios.orange * 0.8)
      return "orange";
    if (best.name === "red" && ratios.red >= 0.22 && ratios.orange < ratios.red * 0.8)
      return "red";
    if (best.name === "lemon" && ratios.lemon >= 0.22) return "lemon";
    if (best.name === "blue" && ratios.blue >= 0.22) return "blue";
    return null;
  }

  return { clearlyEmpty, classifyPotionType };
});
