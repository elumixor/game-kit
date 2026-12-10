import { describe, expect, test } from "bun:test";
import { type AdError, type AdType, adsInBuild, CrazyGames, type RawSdk, shouldLoadSdk } from "./crazygames.ts";
import { memoryStorage } from "./storage.ts";

type AdBehaviour = "finish" | { error: AdError } | "throw";
/** "account": the Data module works. The other two make its methods throw that SDK error code. */
type DataBehaviour = "account" | "dataModuleDisabled" | "dataLimitExcedeed";

function fakeSdk(environment: RawSdk["environment"] = "crazygames", ad: AdBehaviour = "finish", data: DataBehaviour = "account") {
  const calls: string[] = [];
  /** What the SDK holds for the player: the guest's data, or the account's after a login. */
  const cloud = new Map<string, string>();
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
    data: {
      getItem(key) {
        if (data === "dataModuleDisabled") throw { code: data, message: "Progress Save was not selected" };
        return cloud.get(key) ?? null;
      },
      setItem(key, value) {
        if (data !== "account") throw { code: data, message: "Data was not saved" };
        cloud.set(key, value);
      },
    },
  };
  return { sdk, calls, cloud, changeSettings: (s: { muteAudio?: boolean }) => settingsListener?.(s) };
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

describe("CrazyGames saves", () => {
  test("on CrazyGames progress lives in the SDK Data module, not on the device", async () => {
    const { sdk, cloud } = fakeSdk();
    const device = memoryStorage();
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => sdk, storage: device });
    await cg.init();
    cg.saves.set("game.meta", '{"runs":3}');
    expect(cloud.get("game.meta")).toBe('{"runs":3}');
    expect(device.get("game.meta")).toBeNull();
    expect(cg.saves.get("game.meta")).toBe('{"runs":3}');
  });

  test("a guest's progress is there again after login: the SDK moved it to the account and reloaded the game", async () => {
    const { sdk } = fakeSdk();
    const guest = new CrazyGames({ location: onCrazyGames, load: async () => sdk, storage: memoryStorage() });
    await guest.init();
    guest.saves.set("game.meta", '{"runs":3}');

    const afterLogin = new CrazyGames({ location: onCrazyGames, load: async () => sdk, storage: memoryStorage() });
    await afterLogin.init();
    expect(afterLogin.saves.get("game.meta")).toBe('{"runs":3}');
  });

  test("saves used before init throw where the SDK will load: the Data module has nothing until then", async () => {
    const { sdk } = fakeSdk();
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => sdk, storage: memoryStorage() });
    expect(() => cg.saves.get("game.meta")).toThrow("before init()");
    expect(() => cg.saves.set("game.meta", "1")).toThrow("before init()");
    await cg.init();
    expect(cg.saves.get("game.meta")).toBeNull();
  });

  test("off CrazyGames saves stay on the device, before init too", async () => {
    const device = memoryStorage();
    const cg = new CrazyGames({ location: { hostname: "itch.zone", search: "" }, storage: device });
    cg.saves.set("game.meta", "early");
    expect(device.get("game.meta")).toBe("early");
    await cg.init();
    expect(cg.saves.get("game.meta")).toBe("early");
  });

  test("submitted without the Data module, or without a working SDK: saves stay on the device", async () => {
    const disabled = fakeSdk("crazygames", "finish", "dataModuleDisabled");
    const broken = fakeSdk();
    broken.sdk.init = async () => {
      throw new Error("sitelock");
    };
    for (const { sdk, cloud } of [disabled, broken, fakeSdk("disabled")]) {
      const device = memoryStorage();
      const cg = new CrazyGames({ location: onCrazyGames, load: async () => sdk, storage: device });
      await cg.init();
      cg.saves.set("game.meta", "local");
      expect(device.get("game.meta")).toBe("local");
      expect(cg.saves.get("game.meta")).toBe("local");
      expect(cloud.size).toBe(0);
    }
  });

  test("a save the Data module refuses (over 1 MB) does not throw", async () => {
    const { sdk } = fakeSdk("crazygames", "finish", "dataLimitExcedeed");
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => sdk, storage: memoryStorage() });
    await cg.init();
    expect(() => cg.saves.set("game.meta", "x".repeat(8))).not.toThrow();
    expect(cg.saves.get("game.meta")).toBeNull();
  });

  test("the SDK script does not load: saves stay on the device", async () => {
    const blocked = async () => undefined;
    const failing = async () => {
      throw new Error("network");
    };
    for (const load of [blocked, failing]) {
      const device = memoryStorage();
      device.set("game.meta", "before");
      const cg = new CrazyGames({ location: onCrazyGames, load, storage: device });
      await cg.init();
      expect(cg.saves.get("game.meta")).toBe("before");
      cg.saves.set("game.meta", "after");
      expect(device.get("game.meta")).toBe("after");
    }
  });
});

describe("CrazyGames saves: progress from before the Data module", () => {
  /** A session on CrazyGames over the given device storage and SDK. */
  async function session(device = memoryStorage(), fake = fakeSdk()) {
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => fake.sdk, storage: device });
    await cg.init();
    return { cg, device, cloud: fake.cloud };
  }
  const played = () => {
    const device = memoryStorage();
    device.set("game.meta", '{"runs":7}');
    return device;
  };

  test("the device's save under the same key is carried into the Data module at the first read", async () => {
    const { cg, device, cloud } = await session(played());
    expect(cg.saves.get("game.meta")).toBe('{"runs":7}');
    expect(cloud.get("game.meta")).toBe('{"runs":7}');
    expect(device.get("game.meta")).toBe('{"runs":7}');
    expect(cg.saves.get("other.key")).toBeNull();
  });

  test("it is carried once: a player who starts over later does not get the old save again", async () => {
    const device = played();
    const first = await session(device);
    first.cg.saves.get("game.meta");

    const later = await session(device);
    expect(later.cg.saves.get("game.meta")).toBeNull();
    expect(later.cloud.size).toBe(0);
  });

  test("it never replaces what the Data module has: the account's progress wins", async () => {
    const fake = fakeSdk();
    fake.cloud.set("game.meta", '{"runs":40}');
    const { cg, device, cloud } = await session(played(), fake);
    expect(cg.saves.get("game.meta")).toBe('{"runs":40}');
    expect(cloud.get("game.meta")).toBe('{"runs":40}');
    expect(device.get("game.meta")).toBe('{"runs":7}');
  });

  test("it never replaces a save made in this session", async () => {
    const { cg, cloud } = await session(played());
    cg.saves.set("game.meta", '{"runs":8}');
    expect(cg.saves.get("game.meta")).toBe('{"runs":8}');
    expect(cloud.get("game.meta")).toBe('{"runs":8}');
  });

  test("when the Data module refuses it, the player still has it, and the next session carries it", async () => {
    const device = played();
    const refused = await session(device, fakeSdk("crazygames", "finish", "dataLimitExcedeed"));
    expect(refused.cg.saves.get("game.meta")).toBe('{"runs":7}');
    expect(refused.cloud.size).toBe(0);

    const next = await session(device);
    expect(next.cg.saves.get("game.meta")).toBe('{"runs":7}');
    expect(next.cloud.get("game.meta")).toBe('{"runs":7}');
  });
});

describe("adsInBuild", () => {
  test("only a CrazyGames build made with --ads offers ads: a web or itch.io build has no one to serve them", () => {
    expect(adsInBuild("crazygames", true)).toBe(true);
    expect(adsInBuild("crazygames", false)).toBe(false);
    expect(adsInBuild("web", false)).toBe(false);
    expect(adsInBuild("web", true)).toBe(false);
    expect(adsInBuild("itch", true)).toBe(false);
  });
});

describe("CrazyGames Basic Launch", () => {
  test("never touches banners or the deprecated invite button", async () => {
    const { sdk } = fakeSdk();
    const touched: string[] = [];
    const guarded = new Proxy(sdk, {
      get(target, key) {
        if (key === "banner") touched.push("banner");
        return Reflect.get(target, key);
      },
    });
    guarded.game = new Proxy(sdk.game, {
      get(target, key) {
        if (key === "showInviteButton" || key === "hideInviteButton" || key === "inviteLink") touched.push(String(key));
        return Reflect.get(target, key);
      },
    });
    const cg = new CrazyGames({ location: onCrazyGames, load: async () => guarded, storage: memoryStorage() });
    await cg.init();
    cg.loadingStart();
    cg.loadingStop();
    cg.gameplayStart();
    await cg.requestAd("midgame");
    await cg.requestAd("rewarded");
    await cg.hasAdblock();
    cg.happytime();
    cg.gameplayStop();
    cg.saves.set("game.meta", "1");
    expect(touched).toEqual([]);
  });
});
