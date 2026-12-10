/**
 * Thin wrapper over the CrazyGames HTML5 SDK v3 (https://docs.crazygames.com/sdk/intro/).
 *
 * The SDK script is only loaded on CrazyGames domains (or with `?useLocalSdk=true` for local testing),
 * so itch.io and other hosts never fetch it. Everywhere else every call is a no-op and ads resolve as
 * not shown, so game code never branches on the platform.
 *
 * Basic Launch: no banners (the banner module is never used), and no invite button (deprecated for room data).
 */
import { type KeyValue, safeStorage } from "./storage.ts";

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

/** The SDK Data module (https://docs.crazygames.com/sdk/data/): the localStorage API, filled when `init()` resolves. */
export interface DataModule {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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
  data?: DataModule;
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
  /** Where saves go when the Data module is not there. Defaults to localStorage. */
  storage?: KeyValue;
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

/** Ads come only from the CrazyGames SDK: a build offers them only when it is a CrazyGames build made with `--ads`. */
export const adsInBuild = (target: string, requested: boolean) => target === "crazygames" && requested;

/** Device-storage mark: the save the device had under this key went to the Data module. */
const carriedKey = (key: string) => `mg.carried.${key}`;

/**
 * The Data module as a KeyValue. A save it refuses (over its 1 MB limit) is reported, not thrown.
 *
 * Progress from before the game used the Data module is still on the device under the same key. The first read of a
 * key the Data module does not have copies that save over, once per device. It only ever fills an empty key, so what
 * the Data module holds (the account's progress, or a later save) always wins, and the device copy stays in place.
 */
function dataStorage(data: DataModule, device: KeyValue): KeyValue {
  const save = (key: string, value: string) => {
    try {
      data.setItem(key, value);
      return true;
    } catch (error) {
      console.warn("[crazygames] save failed", error);
      return false;
    }
  };
  return {
    get(key) {
      const value = data.getItem(key);
      if (value !== null || device.get(carriedKey(key)) === "1") return value;
      const old = device.get(key);
      if (old !== null && save(key, old)) device.set(carriedKey(key), "1");
      return old;
    },
    set: (key, value) => void save(key, value),
  };
}

export class CrazyGames {
  #sdk?: RawSdk;
  #playing = false;
  #loading = false;
  #ready = false;
  #data?: KeyValue;
  readonly #device: KeyValue;
  readonly #options: CrazyGamesOptions;

  /**
   * Player progress. On CrazyGames it is the SDK Data module: a guest's saves stay in the browser, and when the
   * player logs in the SDK moves them to the account and reloads the game. Everywhere else, and when the game was
   * submitted without the Data module, it is the device storage.
   * A save the device already had under a key is carried into the Data module the first time that key is read.
   * The Data module has the saves only once `init()` resolved: where the SDK will load, earlier use throws.
   */
  readonly saves: KeyValue = {
    get: (key) => this.#saveStore().get(key),
    set: (key, value) => this.#saveStore().set(key, value),
  };

  constructor(options: CrazyGamesOptions = {}) {
    this.#options = options;
    this.#device = options.storage ?? safeStorage();
  }

  get #location() {
    return this.#options.location ?? globalThis.location;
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
    const location = this.#location;
    try {
      if (!location || !shouldLoadSdk(location)) return;
      const sdk = await (this.#options.load ?? loadScript)();
      if (!sdk) return;
      await sdk.init();
      this.#sdk = sdk;
      sdk.game.addSettingsChangeListener?.((settings) => this.#options.onMute?.(Boolean(settings.muteAudio)));
      this.#data = this.#dataModule(sdk);
    } catch (error) {
      console.warn("[crazygames] init failed, running without SDK", error);
      this.#sdk = undefined;
    } finally {
      this.#ready = true;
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

  #saveStore(): KeyValue {
    const location = this.#location;
    if (!this.#ready && location && shouldLoadSdk(location))
      throw new Error("Saves used before init() resolved: on CrazyGames they live in the SDK Data module, which is empty until then");
    return this.#data ?? this.#device;
  }

  /** The Data module when it works here: its methods throw `dataModuleDisabled` when the game was submitted without it. */
  #dataModule(sdk: RawSdk) {
    if (!sdk.data || !this.active) return undefined;
    try {
      sdk.data.getItem("mg.probe");
      return dataStorage(sdk.data, this.#device);
    } catch (error) {
      console.warn("[crazygames] Data module is off, saves stay on this device", error);
      return undefined;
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
