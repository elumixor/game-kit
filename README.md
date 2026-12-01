# game-kit

Shared runtime for the small web games: telemetry (to the games hub's collector), the CrazyGames and itch.io platform layer, safe storage, input, sfx, the privacy notice, debug flags, the Vite config and the `game-kit` build CLI.

It holds no art, no styling and no game code: each game owns its look.

```sh
bun add github:elumixor/game-kit#v0.1.0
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

Games pin a tag, so a kit change reaches a game only when the game bumps it. Release: bump `version`, commit, `git tag v<version> && git push --follow-tags`.

New game: `gh repo create elumixor/game-<name> --private --template elumixor/game-template --clone`.
