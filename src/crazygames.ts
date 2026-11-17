/**
 * Thin wrapper over the CrazyGames HTML5 SDK v3 (https://docs.crazygames.com/sdk/intro/).
 *
 * The SDK script is only loaded on CrazyGames domains (or with `?useLocalSdk=true` for local testing),
 * so itch.io and other hosts never fetch it. Everywhere else every call is a no-op and ads resolve as
 * not shown, so game code never branches on the platform.
 */

export const SDK_URL = "https://sdk.crazygames.com/crazygames-sdk-v3.js";

export type AdType = "midgame" | "rewarded";
export type Environment = "local" | "crazygames" | "disabled" | "none";

export interface AdError {
  code: "adsDisabled" | "unfilled" | "adblock" | "adCooldown" | "other" | string;
  message: string;
}

export interface AdResult {
  /** The ad played to the end (for rewarded: grant the reward). */
  shown: boolean;
  error?: AdError;
}

interface AdCallbacks {
  adStarted?: () => void;
  adFinished?: () => void;
  adError?: (error: AdError) => void;
}

interface GameSettings {
  muteAudio?: boolean;
  disableChat?: boolean;
}

/** The subset of `window.CrazyGames.SDK` this wrapper uses. */
export interface RawSdk {
  environment: "local" | "crazygames" | "disabled";
  init(): Promise<void>;
  game: {
    gameplayStart(): void;
    gameplayStop(): void;
    loadingStart(): void;
    loadingStop(): void;
    happytime(): void;
    settings?: GameSettings;
    addSettingsChangeListener?(listener: (settings: GameSettings) => void): void;
  };
  ad: {
    requestAd(type: AdType, callbacks: AdCallbacks): void;
    hasAdblock?(): Promise<boolean>;
  };
}

export interface CrazyGamesOptions {
  /** Page URL, used to decide whether to load the SDK. */
  location?: { hostname: string; search: string };
  /** Loads the SDK script and returns `window.CrazyGames.SDK`. Injected in tests. */
  load?: () => Promise<RawSdk | undefined>;
  /** Called with true when an ad starts and false when it ends: mute audio and pause there. */
  onAdPause?: (paused: boolean) => void;
  /** Called when the platform's mute setting changes. */
  onMute?: (muted: boolean) => void;
}

const isCrazyGamesHost = (hostname: string) => /(^|\.)crazygames\.[a-z.]+$/i.test(hostname) || /(^|\.)1001juegos\.com$/i.test(hostname);

export function shouldLoadSdk(location: { hostname: string; search: string }) {
  return isCrazyGamesHost(location.hostname) || new URLSearchParams(location.search).get("useLocalSdk") === "true";
}

function loadScript(): Promise<RawSdk | undefined> {
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.onload = () => resolve((window as unknown as { CrazyGames?: { SDK?: RawSdk } }).CrazyGames?.SDK);
    script.onerror = () => resolve(undefined);
    document.head.appendChild(script);
  });
}

export class CrazyGames {
  #sdk?: RawSdk;
  #playing = false;
  #loading = false;
  readonly #options: CrazyGamesOptions;

  constructor(options: CrazyGamesOptions = {}) {
    this.#options = options;
  }

  /** "none" until init resolves with an SDK, or when not on CrazyGames. */
  get environment(): Environment {
    return this.#sdk?.environment ?? "none";
  }

  /** True when SDK calls reach CrazyGames (or its local test overlay). */
  get active() {
    return this.environment === "crazygames" || this.environment === "local";
  }

  get muted() {
    return Boolean(this.#sdk?.game.settings?.muteAudio);
  }

  async init(): Promise<void> {
    const location = this.#options.location ?? globalThis.location;
    if (!location || !shouldLoadSdk(location)) return;
    try {
      const sdk = await (this.#options.load ?? loadScript)();
      if (!sdk) return;
      await sdk.init();
      this.#sdk = sdk;
      sdk.game.addSettingsChangeListener?.((settings) => this.#options.onMute?.(Boolean(settings.muteAudio)));
    } catch (error) {
      console.warn("[crazygames] init failed, running without SDK", error);
      this.#sdk = undefined;
    }
  }

  loadingStart() {
    if (this.#loading) return;
    this.#loading = true;
    this.#call((sdk) => sdk.game.loadingStart());
  }

  loadingStop() {
    if (!this.#loading) return;
    this.#loading = false;
    this.#call((sdk) => sdk.game.loadingStop());
  }

  /** Player started or resumed playing. Repeated calls are collapsed. */
  gameplayStart() {
    if (this.#playing) return;
    this.#playing = true;
    this.#call((sdk) => sdk.game.gameplayStart());
  }

  /** Player stopped playing (death, menu, pause). Repeated calls are collapsed. */
  gameplayStop() {
    if (!this.#playing) return;
    this.#playing = false;
    this.#call((sdk) => sdk.game.gameplayStop());
  }

  /** A moment of joy (new best, level complete). */
  happytime() {
    this.#call((sdk) => sdk.game.happytime());
  }

  /** Shows an ad; resolves once it ends. Never rejects. Without the SDK resolves `{ shown: false }`. */
  requestAd(type: AdType): Promise<AdResult> {
    const sdk = this.#sdk;
    if (!sdk || !this.active) return Promise.resolve({ shown: false, error: { code: "adsDisabled", message: "SDK not available" } });
    const wasPlaying = this.#playing;
    this.gameplayStop();
    return new Promise((resolve) => {
      let started = false;
      const done = (result: AdResult) => {
        if (started) this.#options.onAdPause?.(false);
        if (wasPlaying) this.gameplayStart();
        resolve(result);
      };
      try {
        sdk.ad.requestAd(type, {
          adStarted: () => {
            started = true;
            this.#options.onAdPause?.(true);
          },
          adFinished: () => done({ shown: true }),
          adError: (error) => done({ shown: false, error }),
        });
      } catch (error) {
        done({ shown: false, error: { code: "other", message: String(error) } });
      }
    });
  }

  async hasAdblock(): Promise<boolean> {
    try {
      return (await this.#sdk?.ad.hasAdblock?.()) ?? false;
    } catch {
      return false;
    }
  }

  #call(fn: (sdk: RawSdk) => void) {
    if (!this.#sdk || !this.active) return;
    try {
      fn(this.#sdk);
    } catch (error) {
      console.warn("[crazygames] call failed", error);
    }
  }
}
