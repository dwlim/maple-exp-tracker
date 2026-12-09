const { spawn, spawnSync } = require("node:child_process");
const checks = [
  ["tools/test-build.cjs"],
  ["tools/test-session.cjs"],
  ["tools/test-mob-spawn.cjs"],
  ["tools/test-browser-capture.cjs"],
  ["tools/test-map-probe.cjs"],
  ["tools/test-drop-feed.cjs"],
  ["tools/test-reader-drop-feed.cjs"],
  ["tools/test-burst-capture.cjs"],
  ["tools/test-stream-card.cjs"],
  ["tools/test-dashboard-potions.cjs"],
  ["tools/test-quickslots.cjs"],
  ["tools/test-potion-costs.cjs"],
  ["tools/test-debug-downloads.cjs"],
  ["tools/test-level-ocr.cjs"],
  ["tools/test-level-inference.cjs"],
  ["tools/test-hud-regions.cjs"],
  ["tools/test-ideal-scaling.cjs"],
  ["tools/test-percentage-only.cjs"],
  ["tools/test-meso-ocr.cjs"],
  ["tools/test-local-ocr.cjs"],
  ["tools/test-map-name.cjs"],
  ["tools/test-map-sessions.cjs"],
  ["tools/test-hud-font.cjs"],
  ["tools/stress-hud-font.cjs", "--strict"],
];

// Verify the embedded browser bundle before starting independent test processes.
const buildCheck = spawnSync(process.execPath, ["tools/build-app.cjs", "--check"], {
  stdio: "inherit",
});
if (buildCheck.error) throw buildCheck.error;
if (buildCheck.status !== 0) process.exit(buildCheck.status || 1);

const concurrency = Math.min(process.env.CI === "true" ? 4 : 2, checks.length);
let nextCheck = 0;
const failures = [];

function runCheck(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.once("error", (error) => resolve({ code: 1, stdout, stderr: `${stderr}${error}\n` }));
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function runWorker() {
  while (nextCheck < checks.length) {
    const args = checks[nextCheck++];
    const [script] = args;
    process.stdout.write(`Starting ${script}\n`);
    const result = await runCheck(args);
    process.stdout.write(`\n--- ${script} (${result.code === 0 ? "passed" : "FAILED"}) ---\n`);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.code !== 0) failures.push(script);
  }
}

Promise.all(Array.from({ length: concurrency }, runWorker)).then(() => {
  if (failures.length) {
    console.error(`Failed checks: ${failures.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("All application, build and OCR checks passed.");
});
