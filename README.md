# game-kit

Shared runtime for the small web games: telemetry (to the games hub's collector), the CrazyGames and itch.io platform layer, safe storage, input, sfx, the privacy notice, debug flags, the Vite config and the `game-kit` build CLI.

It holds no art, no styling and no game code: each game owns its look.

```sh
bun add github:elumixor/game-kit#v0.2.1
```

```ts
// vite.config.ts
import { gameViteConfig } from "@elumixor/game-kit/vite";
import { defineConfig } from "vite";
export default defineConfig(gameViteConfig());
```

```sh
game-kit build                    # CrazyGames zip in build/<game>.zip, no ads, no telemetry
game-kit build --target itch      # itch.io zip, telemetry to the hub
game-kit build --target web       # the files in site/, for `devkit deploy web`
game-kit build --freeze "<why>"   # pin the game during a portal test (frozen.json)
game-kit check                    # fails when a frozen game changed
```

Every build, of any target, is checked before anything is written: an absolute path, an external font or asset URL (Google Fonts, a CDN), or more than 12 MB in total fails it and names the file. Fonts ship inside the build. The CrazyGames SDK script and the telemetry endpoint are allowed.

Builds ship without ads, so `platform.canOfferRewarded` is false and no rewarded button shows: only CrazyGames serves ads, and not in Basic Launch. `game-kit build --ads` keeps them in a CrazyGames build for Full Launch.

## Saves

Keep player progress in `platform.saves` (`get`, `set`), and read it after `await platform.init()`:

```ts
const saved = readJson<Saved>(platform.saves, "mygame.meta");
platform.saves.set("mygame.meta", JSON.stringify(data));
```

On CrazyGames it is the SDK [Data module](https://docs.crazygames.com/sdk/data/): a guest's progress stays in the browser, and when the player logs in CrazyGames moves it to the account and reloads the game. Select "Yes, using the Data Module from the CrazyGames SDK" for Progress Save when submitting; without it, and on every other host, saves go to localStorage. Reading saves before `init()` throws on CrazyGames, because the Data module is empty until then. `safeStorage()` stays on the device: use it for settings, not for progress.

A game that kept progress in localStorage keeps its key when it moves to `platform.saves`. On CrazyGames the first read of a key the Data module does not have copies the device's save over, once per device; it never replaces what the Data module already holds, and the device copy stays in place.

The kit asks CrazyGames for no banners and has no invite button.

Games pin a tag, so a kit change reaches a game only when the game bumps it. Release: bump `version`, commit, `git tag v<version> && git push --follow-tags`.

New game: `gh repo create elumixor/game-<name> --private --template elumixor/game-template --clone`.
