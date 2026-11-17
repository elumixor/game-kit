import { Analytics, consoleSink, httpSink, nullSink, type Sink } from "./analytics.ts";
import { CrazyGames } from "./crazygames.ts";
import { Sfx } from "./sfx.ts";
import { type KeyValue, safeStorage } from "./storage.ts";

export interface PlatformOptions {
  /** Stable game id: analytics name and storage namespace. */
  game: string;
  version: string;
  /** POST endpoint for analytics events; empty means none (console in dev). */
  analyticsUrl?: string;
  dev?: boolean;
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

/**
 * Everything a scene needs from the outside world: portal SDK, analytics, sound, best score.
 * One instance per game, created in `src/platform.ts`.
 */
export class Platform {
  readonly sdk: CrazyGames;
  readonly analytics: Analytics;
  readonly sfx = new Sfx();
  readonly #storage: KeyValue;
  readonly #options: PlatformOptions;
  #runsSinceAd = 0;
  #lastAdAt = 0;
  #inRun = false;

  constructor(options: PlatformOptions) {
    this.#options = options;
    this.#storage = safeStorage();
    const sink: Sink = options.analyticsUrl ? httpSink(options.analyticsUrl) : options.dev ? consoleSink : nullSink;
    this.analytics = new Analytics({ game: options.game, version: options.version, sink, storage: this.#storage });
    this.sdk = new CrazyGames({
      onAdPause: (paused) => this.sfx.setPaused(paused),
      onMute: (muted) => this.sfx.setMuted(muted || this.#storedMute),
    });
    this.#lastAdAt = Date.now();
  }

  async init() {
    await this.sdk.init();
    this.sfx.setMuted(this.sdk.muted || this.#storedMute);
    const mobile = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    this.analytics.sessionStart({ host: detectHost(globalThis.location?.hostname ?? "", Boolean(this.#options.dev)), mobile, sdk: this.sdk.environment });
    this.analytics.bindLifecycle();
    document.addEventListener("visibilitychange", () => {
      if (!this.#inRun) return;
      if (document.hidden) this.sdk.gameplayStop();
      else this.sdk.gameplayStart();
    });
  }

  get best() {
    return Number(this.#storage.get(this.#key("best"))) || 0;
  }

  runStart() {
    this.#inRun = true;
    this.analytics.runStart();
    this.sdk.gameplayStart();
  }

  /** Ends the run; returns whether it beat the best score (and celebrates it on CrazyGames). */
  runEnd(score: number, props: Record<string, string | number | boolean> = {}) {
    this.#inRun = false;
    this.#runsSinceAd += 1;
    const isBest = score > this.best;
    if (isBest) this.#storage.set(this.#key("best"), String(score));
    this.analytics.runEnd(score, { ...props, newBest: isBest });
    this.sdk.gameplayStop();
    if (isBest && score > 0) this.sdk.happytime();
    return isBest;
  }

  /** Shows a midgame ad when the cadence allows it. Call before restarting a run. */
  async betweenRuns() {
    const { everyRuns, minSeconds } = this.#options.midgame ?? { everyRuns: 3, minSeconds: 180 };
    if (!this.sdk.active || this.#runsSinceAd < everyRuns || Date.now() - this.#lastAdAt < minSeconds * 1000) return;
    this.#runsSinceAd = 0;
    this.#lastAdAt = Date.now();
    const result = await this.sdk.requestAd("midgame");
    this.analytics.track("ad", { type: "midgame", shown: result.shown, error: result.error?.code ?? "" });
  }

  /** Rewarded ad; true means grant the reward. */
  async rewarded(placement: string) {
    const result = await this.sdk.requestAd("rewarded");
    this.analytics.track("ad", { type: "rewarded", placement, shown: result.shown, error: result.error?.code ?? "" });
    if (result.shown) this.#lastAdAt = Date.now();
    return result.shown;
  }

  /** Whether a rewarded ad could be offered (only on CrazyGames). */
  get canOfferRewarded() {
    return this.sdk.environment === "crazygames" || this.sdk.environment === "local";
  }

  toggleMute() {
    const muted = !this.#storedMute;
    this.#storage.set(this.#key("muted"), muted ? "1" : "");
    this.sfx.setMuted(muted || this.sdk.muted);
    return muted;
  }

  get #storedMute() {
    return this.#storage.get(this.#key("muted")) === "1";
  }

  #key(name: string) {
    return `mg.${this.#options.game}.${name}`;
  }
}
