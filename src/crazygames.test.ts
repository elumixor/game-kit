import { describe, expect, test } from "bun:test";
import { type AdError, type AdType, CrazyGames, type RawSdk, shouldLoadSdk } from "./crazygames.ts";

type AdBehaviour = "finish" | { error: AdError } | "throw";

function fakeSdk(environment: RawSdk["environment"] = "crazygames", ad: AdBehaviour = "finish") {
  const calls: string[] = [];
  let settingsListener: ((s: { muteAudio?: boolean }) => void) | undefined;
  const sdk: RawSdk = {
    environment,
    init: async () => void calls.push("init"),
    game: {
      gameplayStart: () => void calls.push("gameplayStart"),
      gameplayStop: () => void calls.push("gameplayStop"),
      loadingStart: () => void calls.push("loadingStart"),
      loadingStop: () => void calls.push("loadingStop"),
      happytime: () => void calls.push("happytime"),
      settings: { muteAudio: false },
      addSettingsChangeListener: (fn) => void (settingsListener = fn),
    },
    ad: {
      requestAd(type: AdType, callbacks) {
        calls.push(`requestAd:${type}`);
        if (ad === "throw") throw new Error("sdk broke");
        if (ad === "finish") {
          callbacks.adStarted?.();
          callbacks.adFinished?.();
        } else callbacks.adError?.(ad.error);
      },
      hasAdblock: async () => true,
    },
  };
  return { sdk, calls, changeSettings: (s: { muteAudio?: boolean }) => settingsListener?.(s) };
}

const onCrazyGames = { hostname: "www.crazygames.com", search: "" };

describe("shouldLoadSdk", () => {
  test("loads on CrazyGames domains and with useLocalSdk", () => {
    expect(shouldLoadSdk({ hostname: "www.crazygames.com", search: "" })).toBe(true);
    expect(shouldLoadSdk({ hostname: "games.crazygames.co.uk", search: "" })).toBe(true);
    expect(shouldLoadSdk({ hostname: "localhost", search: "?useLocalSdk=true" })).toBe(true);
  });

  test("skips itch.io, localhost and look-alike domains", () => {
    expect(shouldLoadSdk({ hostname: "html-classic.itch.zone", search: "" })).toBe(false);
    expect(shouldLoadSdk({ hostname: "localhost", search: "" })).toBe(false);
    expect(shouldLoadSdk({ hostname: "notcrazygames.com", search: "" })).toBe(false);
  });
});

describe("CrazyGames off-platform", () => {
  test("never loads the script and every call is a no-op", async () => {
    let loaded = false;
    const cg = new CrazyGames({ location: { hostname: "itch.zone", search: "" }, load: async () => ((loaded = true), undefined) });
    await cg.init();
    expect(loaded).toBe(false);
    expect(cg.environment).toBe("none");
    expect(cg.active).toBe(false);
    cg.gameplayStart();
    cg.gameplayStop();
    cg.loadingStart();
    cg.loadingStop();
    cg.happytime();
    expect(await cg.requestAd("rewarded")).toMatchObject({ shown: false, error: { code: "adsDisabled" } });
    expect(await cg.hasAdblock()).toBe(false);
  });

  test("a failing script load or init leaves the wrapper inert", async () => {
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => undefined });
    await cg.init();
    expect(cg.active).toBe(false);

    const broken = fakeSdk();
    broken.sdk.init = async () => {
      throw new Error("sitelock");
    };
    const cg2 = new CrazyGames({ location: onCrazyGames, load: async () => broken.sdk });
    await cg2.init();
    expect(cg2.active).toBe(false);
    cg2.gameplayStart();
    expect(broken.calls).toEqual([]);
  });

  test("disabled environment makes no SDK calls (they would throw)", async () => {
    const { sdk, calls } = fakeSdk("disabled");
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => sdk });
    await cg.init();
    cg.gameplayStart();
    expect(cg.active).toBe(false);
    expect((await cg.requestAd("midgame")).shown).toBe(false);
    expect(calls).toEqual(["init"]);
  });
});

describe("CrazyGames on-platform", () => {
  async function ready(ad?: AdBehaviour) {
    const fake = fakeSdk("crazygames", ad);
    const pauses: boolean[] = [];
    const mutes: boolean[] = [];
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => fake.sdk, onAdPause: (p) => pauses.push(p), onMute: (m) => mutes.push(m) });
    await cg.init();
    return { ...fake, cg, pauses, mutes };
  }

  test("forwards lifecycle calls and collapses repeats", async () => {
    const { cg, calls } = await ready();
    cg.loadingStart();
    cg.loadingStart();
    cg.loadingStop();
    cg.gameplayStart();
    cg.gameplayStart();
    cg.gameplayStop();
    cg.gameplayStop();
    cg.happytime();
    expect(calls).toEqual(["init", "loadingStart", "loadingStop", "gameplayStart", "gameplayStop", "happytime"]);
  });

  test("midgame ad pauses gameplay and audio, then resumes", async () => {
    const { cg, calls, pauses } = await ready("finish");
    cg.gameplayStart();
    const result = await cg.requestAd("midgame");
    expect(result).toEqual({ shown: true });
    expect(pauses).toEqual([true, false]);
    expect(calls).toEqual(["init", "gameplayStart", "gameplayStop", "requestAd:midgame", "gameplayStart"]);
  });

  test("ad error resolves not shown and does not resume a stopped game", async () => {
    const { cg, calls, pauses } = await ready({ error: { code: "unfilled", message: "No ad available" } });
    const result = await cg.requestAd("rewarded");
    expect(result).toEqual({ shown: false, error: { code: "unfilled", message: "No ad available" } });
    expect(pauses).toEqual([]);
    expect(calls).toEqual(["init", "requestAd:rewarded"]);
  });

  test("a throwing requestAd resolves instead of rejecting", async () => {
    const { cg } = await ready("throw");
    expect(await cg.requestAd("rewarded")).toMatchObject({ shown: false, error: { code: "other" } });
  });

  test("relays mute settings and adblock detection", async () => {
    const { cg, changeSettings, mutes } = await ready();
    changeSettings({ muteAudio: true });
    expect(mutes).toEqual([true]);
    expect(await cg.hasAdblock()).toBe(true);
    expect(cg.environment).toBe("crazygames");
  });
});
