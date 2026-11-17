import type Phaser from "phaser";

/** `?debug=<mode>` from the page URL (e.g. `boss`, `stress`), or undefined. Works in every build. */
export const debugMode: string | undefined = new URLSearchParams(globalThis.location?.search ?? "").get("debug") ?? undefined;

/** Debug output for headless runs: console lines prefixed `[debug]`, plus a copy on `window.__debug`. */
export function debugLog(event: string, data: Record<string, unknown> = {}) {
  console.info(`[debug] ${event} ${JSON.stringify(data)}`);
  const host = globalThis as { __debug?: { event: string; data: unknown }[] };
  host.__debug = [...(host.__debug ?? []), { event, data }];
}

/**
 * Counts rendered frames for `seconds` of wall time from now and logs `[debug] fps {avg, min, frames, workMs, p95Ms}`
 * (min = worst 1-second window; workMs/p95Ms = main-thread time per frame from prestep to postrender, i.e. what the
 * game itself costs, independent of a slow or software GPU). Stops early if the scene shuts down.
 */
export function logFps(scene: Phaser.Scene, seconds: number, extra: () => Record<string, unknown> = () => ({})) {
  const start = performance.now();
  let frames = 0;
  let windowStart = start;
  let windowFrames = 0;
  let min = Number.POSITIVE_INFINITY;
  let stepStart = 0;
  const work: number[] = [];
  const onPre = () => {
    stepStart = performance.now();
  };
  const onRendered = () => {
    if (stepStart) work.push(performance.now() - stepStart);
  };
  const off = () => {
    scene.game.events.off("prestep", onPre);
    scene.game.events.off("postrender", onRendered);
    scene.game.events.off("poststep", onStep);
  };
  const onStep = () => {
    const now = performance.now();
    frames += 1;
    windowFrames += 1;
    if (now - windowStart >= 1000) {
      min = Math.min(min, (windowFrames * 1000) / (now - windowStart));
      windowStart = now;
      windowFrames = 0;
    }
    if (now - start < seconds * 1000) return;
    off();
    const avg = (frames * 1000) / (now - start);
    const round = (n: number) => Math.round(n * 10) / 10;
    work.sort((a, b) => a - b);
    const workMs = work.reduce((sum, ms) => sum + ms, 0) / Math.max(1, work.length);
    const p95Ms = work[Math.floor(work.length * 0.95)] ?? 0;
    debugLog("fps", { avg: round(avg), min: round(min), frames, seconds, workMs: round(workMs), p95Ms: round(p95Ms), ...extra() });
  };
  scene.game.events.on("prestep", onPre);
  scene.game.events.on("postrender", onRendered);
  scene.game.events.on("poststep", onStep);
  scene.events.once("shutdown", off);
}
