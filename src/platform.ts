import { Analytics, batchSink, consoleSink, nullSink, type Props, type Sink } from "./analytics.ts";
import { CrazyGames } from "./crazygames.ts";
import { rendererInfo } from "./game.ts";
import { showPrivacyNotice, telemetryOptedOut } from "./privacy.ts";
import { Sfx } from "./sfx.ts";
import { type KeyValue, safeStorage } from "./storage.ts";

/** Build-time settings, normally `import.meta.env` of the game's Vite build. */
/** Screen shake setting: reduced (default, 40% of the authored intensity), off or full. */
export type ShakeMode = "reduced" | "off" | "full";
const SHAKE_SCALE: Record<ShakeMode, number> = { reduced: 0.4, off: 0, full: 1 };
const SHAKE_NEXT: Record<ShakeMode, ShakeMode> = { reduced: "off", off: "full", full: "reduced" };

/** Anything with Phaser's camera shake signature. */
interface Shakeable {
  shake(duration: number, intensity: number): unknown;
}

export interface BuildEnv {
  DEV?: boolean;
  /** Telemetry collector; empty means none (console in dev). The hub sets `/api/t`. */
  VITE_ANALYTICS_URL?: string;
  /** Short git sha, set by gameViteConfig. */
  VITE_BUILD?: string;
  /** Portal the build is for: `web` (default), `itch` or `crazygames`. */
  VITE_TARGET?: string;
  /** `on` forces telemetry on a crazygames build, `off` turns it off everywhere. */
  VITE_TELEMETRY?: string;
  /** `off` removes every ad request and rewarded offer: every build but a CrazyGames one made with `--ads`. */
  VITE_ADS?: string;
}

export interface PlatformOptions {
  /** Stable game id: analytics name and storage namespace. */
  game: string;
  version: string;
  env?: BuildEnv;
  /** Midgame ad between runs: at most once per `minSeconds`, after at least `everyRuns` runs. */
  midgame?: { everyRuns: number; minSeconds: number };
}

/** Where the build is running, sent with session_start to split metrics per portal. */
export function detectHost(hostname: string, dev: boolean) {
  if (dev) return "dev";
  if (/crazygames\./i.test(hostname)) return "crazygames";
  if (/itch\.(io|zone)$|hwcdn\.net$/i.test(hostname)) return "itch";
  return hostname || "unknown";
}

/** Playtest channels a share link can name with `?src=`; anything else becomes "other". */
export const PLAY_SOURCES = ["friends", "itch", "reddit", "hub", "cg"] as const;
const SRC_KEY = "mg.src";

/**
 * Playtest channel of this tab: `?src=` (normalized, kept in sessionStorage so restarts and in-game
 * navigation keep it), else the one stored earlier in the tab, else `fallback` (the host).
 */
export function playSource(fallback: string, search = globalThis.location?.search ?? "") {
  const raw = new URLSearchParams(search).get("src");
  let session: Storage | undefined;
  try {
    session = globalThis.sessionStorage;
  } catch {}
  if (raw !== null) {
    const src = (PLAY_SOURCES as readonly string[]).includes(raw.toLowerCase()) ? raw.toLowerCase() : "other";
    try {
      session?.setItem(SRC_KEY, src);
    } catch {}
    return src;
  }
  try {
    const stored = session?.getItem(SRC_KEY);
    if (stored) return stored;
  } catch {}
  return fallback;
}

/** Coarse device class from the user agent: no version numbers, nothing that singles out a device. */
export function deviceInfo(): Props {
  const ua = globalThis.navigator?.userAgent ?? "";
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? "ios"
    : /Android/.test(ua)
      ? "android"
      : /Mac/.test(ua)
        ? "mac"
        : /Win/.test(ua)
          ? "windows"
          : /CrOS/.test(ua)
            ? "chromeos"
            : /Linux/.test(ua)
              ? "linux"
              : "other";
  const browser = /Edg\//.test(ua) ? "edge" : /Firefox\//.test(ua) ? "firefox" : /Chrome\//.test(ua) ? "chrome" : /Safari\//.test(ua) ? "safari" : "other";
  const short = Math.min(globalThis.screen?.width ?? 0, globalThis.screen?.height ?? 0);
  const device = !touch ? "desktop" : short >= 700 ? "tablet" : "mobile";
  return {
    device,
    mobile: device !== "desktop",
    os,
    browser,
    screen: `${globalThis.screen?.width ?? 0}x${globalThis.screen?.height ?? 0}`,
    viewport: `${globalThis.innerWidth ?? 0}x${globalThis.innerHeight ?? 0}`,
    dpr: Math.round((globalThis.devicePixelRatio ?? 1) * 100) / 100,
  };
}

/** Frames slower than this count as long frames (a visible hitch). */
const LONG_FRAME_MS = 50;

/** Median and 10th-percentile fps of a window of frame times, frames over 50 ms and the frame count. Empty without frames. */
export function frameStats(frameMs: number[]): Props {
  if (!frameMs.length) return {};
  const sorted = [...frameMs].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 1;
  return {
    fpsMed: Math.round(1000 / Math.max(1, at(0.5))),
    fpsP10: Math.round(1000 / Math.max(1, at(0.9))),
    longFrames: frameMs.filter((ms) => ms > LONG_FRAME_MS).length,
    frames: frameMs.length,
  };
}

/**
 * Everything a scene needs from the outside world: portal SDK, telemetry, sound, saves, best score.
 * One instance per game, created in `src/platform.ts`.
 */
export class Platform {
  readonly sdk: CrazyGames;
  readonly analytics: Analytics;
  readonly sfx = new Sfx();
  /** Whether events leave the device (false on CrazyGames builds, after opt-out, or without a collector). */
  readonly telemetry: boolean;
  /** Playtest channel (see playSource), sent with every event. */
  readonly src: string;
  /**
   * Player progress: keep every save here. On CrazyGames it is the SDK Data module (a guest's progress moves to the
   * account at login), elsewhere localStorage. Read it after `init()`: on CrazyGames it throws before.
   */
  readonly saves: KeyValue;
  readonly #host: string;
  readonly #storage: KeyValue;
  readonly #options: PlatformOptions;
  readonly #env: BuildEnv;
  #runsSinceAd = 0;
  #lastAdAt = 0;
  #inRun = false;
  /** Ads unavailable: off in this build, or the SDK answered adsDisabled / adblock. */
  #adsOff = false;
  /** Milliseconds the page spent hidden before `loaded()`: background tabs do not render, so that time is not load time. */
  #hiddenMs = 0;
  #hiddenSince: number | undefined;
  /** Frame times (ms) since the last `sample()`. */
  #sampleFrames: number[] = [];
  /** Frame times (ms) since the last `fps` event. */
  #fpsFrames: number[] = [];
  /** Last ~2 s of frames for `fps`: end times and durations. */
  #recentAt: number[] = [];
  #recentMs: number[] = [];

  constructor(options: PlatformOptions) {
    this.#options = options;
    this.#env = options.env ?? {};
    this.#storage = safeStorage();
    const url = this.#env.VITE_ANALYTICS_URL ?? "";
    const onCrazyGames = this.target === "crazygames" || /crazygames\./i.test(globalThis.location?.hostname ?? "");
    const allowed = this.#env.VITE_TELEMETRY === "on" || (this.#env.VITE_TELEMETRY !== "off" && !onCrazyGames);
    this.telemetry = Boolean(url) && allowed && !telemetryOptedOut(this.#storage);
    this.#host = detectHost(globalThis.location?.hostname ?? "", Boolean(this.#env.DEV));
    this.src = playSource(this.#host);
    const sink: Sink = this.telemetry ? batchSink(url, { storage: this.#storage, game: options.game }) : this.#env.DEV ? consoleSink : nullSink;
    this.analytics = new Analytics({ game: options.game, version: options.version, build: this.#env.VITE_BUILD, src: this.src, sink, storage: this.#storage });
    this.sdk = new CrazyGames({
      onAdPause: (paused) => this.sfx.setPaused(paused),
      onMute: (muted) => this.sfx.setMuted(muted || this.#storedMute),
      storage: this.#storage,
    });
    this.saves = this.sdk.saves;
    this.#lastAdAt = Date.now();
    this.#adsOff = this.#env.VITE_ADS === "off";
    if (typeof document !== "undefined") {
      if (document.hidden) this.#hiddenSince = 0;
      document.addEventListener("visibilitychange", () => {
        const now = globalThis.performance?.now() ?? 0;
        if (document.hidden) this.#hiddenSince ??= now;
        else if (this.#hiddenSince !== undefined) {
          this.#hiddenMs += now - this.#hiddenSince;
          this.#hiddenSince = undefined;
        }
      });
    }
  }

  get target() {
    return this.#env.VITE_TARGET || "web";
  }

  async init() {
    await this.sdk.init();
    this.sfx.setMuted(this.sdk.muted || this.#storedMute);
    this.analytics.sessionStart({ src: this.src, host: this.#host, target: this.target, sdk: this.sdk.environment, ...deviceInfo(), ...rendererInfo() });
    this.analytics.bindLifecycle();
    if (this.telemetry) showPrivacyNotice(this.#storage);
    this.#meterFrames();
    document.addEventListener("visibilitychange", () => {
      if (!this.#inRun) return;
      this.analytics.track("pause", { reason: document.hidden ? "hidden" : "visible", runTime: Math.round(this.analytics.runTime) });
      if (document.hidden) this.sdk.gameplayStop();
      else this.sdk.gameplayStart();
    });
  }

  /** Call when the first playable screen is ready: ends the SDK loading phase and records the load time. */
  loaded() {
    this.sdk.loadingStop();
    const ms = globalThis.performance?.now() ?? 0;
    const hidden = this.#hiddenMs + (this.#hiddenSince === undefined ? 0 : ms - this.#hiddenSince);
    this.analytics.track("loaded", { ms: Math.round(ms), visibleMs: Math.round(ms - hidden), background: hidden > 0 });
  }

  get best() {
    return Number(this.saves.get(this.#key("best"))) || 0;
  }

  /** Seconds into the current run. */
  get runTime() {
    return this.analytics.runTime;
  }

  runStart(props: Props = {}) {
    this.#inRun = true;
    this.analytics.runStart({ shake: this.shake, ...props });
    this.sdk.gameplayStart();
  }

  /** Ends the run; returns whether it beat the best score (and celebrates it on CrazyGames). Props: `cause`, `level`, ... */
  runEnd(score: number, props: Props = {}) {
    this.#inRun = false;
    this.#runsSinceAd += 1;
    const isBest = score > this.best;
    if (isBest) this.saves.set(this.#key("best"), String(score));
    this.analytics.runEnd(score, { ...props, newBest: isBest });
    this.sdk.gameplayStop();
    if (isBest && score > 0) this.sdk.happytime();
    return isBest;
  }

  /** Any game event; props are flat numbers/strings/booleans. */
  track(name: string, props: Props = {}) {
    this.analytics.track(name, props);
  }

  /** Periodic state snapshot during a run (hp, enemies, income...); `runTime` and the window's frame stats (`frameStats`) are added. */
  sample(props: Props) {
    this.analytics.track("sample", { runTime: Math.round(this.analytics.runTime), ...frameStats(this.#sampleFrames), ...props });
    this.#sampleFrames = [];
  }

  /** Median fps over the last 2 s, or undefined before 1 s of frames: for adaptive quality. */
  get fps() {
    const at = this.#recentAt;
    if (!at.length || (at[at.length - 1] ?? 0) - (at[0] ?? 0) < 1000) return undefined;
    return Number(frameStats(this.#recentMs).fpsMed);
  }

  /** Milestone reached for the first time this session, with the time it took. */
  firstGoal(goal: string, props: Props = {}) {
    this.analytics.firstGoal(goal, props);
  }

  /** Player picked one of several options (upgrade, shop item, offer). */
  choice(kind: string, pick: string, props: Props = {}) {
    this.analytics.track("choice", { kind, pick, runTime: Math.round(this.analytics.runTime), ...props });
  }

  /** Menu or settings screen opened. */
  menu(screen: string, props: Props = {}) {
    this.analytics.track("menu", { screen, ...props });
  }

  /** Player paused or resumed. */
  pause(paused: boolean, props: Props = {}) {
    this.analytics.track("pause", { reason: paused ? "pause" : "resume", runTime: Math.round(this.analytics.runTime), ...props });
  }

  /** Player left a run on purpose (quit to menu, reset). */
  quit(where: string, props: Props = {}) {
    this.analytics.track("quit", { where, runTime: Math.round(this.analytics.runTime), ...props });
  }

  /** Shows a midgame ad when the cadence allows it. Call before restarting a run. */
  async betweenRuns() {
    const { everyRuns, minSeconds } = this.#options.midgame ?? { everyRuns: 3, minSeconds: 180 };
    if (!this.sdk.active || this.#adsOff || this.#runsSinceAd < everyRuns || Date.now() - this.#lastAdAt < minSeconds * 1000) return;
    this.#runsSinceAd = 0;
    this.#lastAdAt = Date.now();
    const result = await this.sdk.requestAd("midgame");
    this.#noteAdError(result.error?.code);
    this.analytics.track("ad", { type: "midgame", shown: result.shown, error: result.error?.code ?? "" });
  }

  /** Rewarded ad; true means grant the reward. */
  async rewarded(placement: string) {
    const result = await this.sdk.requestAd("rewarded");
    this.#noteAdError(result.error?.code);
    this.analytics.track("ad", { type: "rewarded", placement, shown: result.shown, error: result.error?.code ?? "" });
    if (result.shown) this.#lastAdAt = Date.now();
    return result.shown;
  }

  /** Whether a rewarded ad could be offered (only on CrazyGames, with ads available). */
  get canOfferRewarded() {
    if (this.#adsOff) return false;
    return this.sdk.environment === "crazygames" || this.sdk.environment === "local";
  }

  get shake(): ShakeMode {
    const stored = this.#storage.get(this.#key("shake"));
    return stored === "off" || stored === "full" ? stored : "reduced";
  }

  /** Cycles screen shake reduced, off, full; returns the new mode. */
  cycleShake() {
    const mode = SHAKE_NEXT[this.shake];
    this.#storage.set(this.#key("shake"), mode);
    this.analytics.track("menu", { screen: "shake", shake: mode });
    return mode;
  }

  /** Camera shake scaled by the player's setting. */
  shakeCamera(camera: Shakeable, duration: number, intensity: number) {
    const scale = SHAKE_SCALE[this.shake];
    if (scale > 0) camera.shake(duration, intensity * scale);
  }

  toggleMute() {
    const muted = !this.#storedMute;
    this.#storage.set(this.#key("muted"), muted ? "1" : "");
    this.sfx.setMuted(muted || this.sdk.muted);
    this.analytics.track("menu", { screen: "mute", muted });
    return muted;
  }

  /**
   * Times every frame while visible: windows for `sample()`, the last 2 s for `fps`, and every 30 s one `fps` event
   * with the 5 s averages (`avg`, `min`, `samples`), the window's frame stats and the renderer.
   */
  #meterFrames() {
    if (typeof requestAnimationFrame !== "function") return;
    let last: number | undefined;
    let frames = 0;
    let windowStart = performance.now();
    let samples: number[] = [];
    // A hidden tab renders nothing: the gap until it shows again is not a frame.
    document.addEventListener("visibilitychange", () => {
      last = undefined;
    });
    const tick = (now: number) => {
      if (last !== undefined && !document.hidden) {
        const ms = now - last;
        if (this.#sampleFrames.length < 20_000) this.#sampleFrames.push(ms);
        if (this.#fpsFrames.length < 20_000) this.#fpsFrames.push(ms);
        this.#recentAt.push(now);
        this.#recentMs.push(ms);
        while ((this.#recentAt[0] ?? now) < now - 2000) {
          this.#recentAt.shift();
          this.#recentMs.shift();
        }
      }
      last = now;
      frames += 1;
      if (now - windowStart >= 5000) {
        if (!document.hidden && now - windowStart < 7000) samples.push(Math.round((frames * 1000) / (now - windowStart)));
        frames = 0;
        windowStart = now;
        if (samples.length >= 6) {
          const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
          this.analytics.track("fps", {
            avg: Math.round(avg),
            min: Math.min(...samples),
            samples: samples.join(","),
            inRun: this.#inRun,
            ...frameStats(this.#fpsFrames),
            ...rendererInfo(),
          });
          samples = [];
          this.#fpsFrames = [];
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /** Stops offering ads for the session once the SDK says they cannot play. */
  #noteAdError(code?: string) {
    if (code === "adsDisabled" || code === "adblock") this.#adsOff = true;
  }

  get #storedMute() {
    return this.#storage.get(this.#key("muted")) === "1";
  }

  #key(name: string) {
    return `mg.${this.#options.game}.${name}`;
  }
}
