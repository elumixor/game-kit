import { describe, expect, test } from "bun:test";
import { checkBuild, MAX_BUILD_MB } from "./build-check.ts";
import { SDK_URL } from "./crazygames.ts";
import { HUB_URL } from "./hub.ts";

const text = (value: string) => new TextEncoder().encode(value);
const page = (head: string, body = "") => text(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`);

/** A build as Vite makes it with `base: "./"`. */
const clean = () => ({
  "index.html": page('<link rel="icon" href="data:," /><script type="module" crossorigin src="./assets/index-abc.js"></script>', '<div id="game"></div>'),
  "privacy.html": page("<style>body{font:16px system-ui}</style>", '<a href="https://example.com/contact">Contact</a>'),
  "assets/index-abc.js": text(
    `const ns="http://www.w3.org/2000/svg",site="https://phaser.io/",api="${HUB_URL}/api/t",sdk="${SDK_URL}";load.image("hero","portraits/hero.webp");if(/^\\/\\//i.test(u))go("/");`,
  ),
  "assets/index-abc.css": text("@font-face{font-family:Game;src:url(./game.woff2)}body{background:url(data:image/png;base64,AAAA)}"),
  "assets/game.woff2": new Uint8Array(1024),
});

describe("checkBuild", () => {
  test("passes a build with relative paths, bundled fonts, the CrazyGames SDK and the telemetry endpoint", () => {
    expect(checkBuild(clean())).toEqual([]);
    expect(
      checkBuild({ ...clean(), "index.html": page(`<script src="${SDK_URL}"></script><script type="module" src="./assets/index-abc.js"></script>`) }),
    ).toEqual([]);
  });

  test("fails on absolute paths in HTML, CSS and JS", () => {
    const problems = checkBuild({
      ...clean(),
      "index.html": page(
        '<link rel="stylesheet" href="/assets/index-abc.css"><script type="module" src="/assets/index-abc.js"></script>',
        '<img srcset="/a.png 1x, b.png 2x">',
      ),
      "assets/index-abc.css": text('body{background:url("/img/bg.webp")}'),
      "assets/index-abc.js": text('load.image("hero","/portraits/hero.webp");load.audio("hit",`/sfx/hit.mp3?v=2`)'),
    });
    expect(problems).toEqual([
      "index.html: absolute path /assets/index-abc.css: the build runs from a sub-folder, use a relative path",
      "index.html: absolute path /assets/index-abc.js: the build runs from a sub-folder, use a relative path",
      "index.html: absolute path /a.png: the build runs from a sub-folder, use a relative path",
      "assets/index-abc.js: absolute path /portraits/hero.webp: the build runs from a sub-folder, use a relative path",
      "assets/index-abc.js: absolute path /sfx/hit.mp3?v=2: the build runs from a sub-folder, use a relative path",
      "assets/index-abc.css: absolute path /img/bg.webp: the build runs from a sub-folder, use a relative path",
    ]);
  });

  test("fails on external fonts: Google Fonts in HTML, CSS and JS", () => {
    const problems = checkBuild({
      ...clean(),
      "index.html": page(
        '<link rel="preconnect" href="https://fonts.gstatic.com"><link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"><style>@import "//fonts.googleapis.com/css?family=Lato";</style>',
      ),
      "assets/index-abc.css": text("@font-face{font-family:Game;src:url(https://cdn.example.com/game.woff2)}"),
      "assets/index-abc.js": text('new FontFace("Inter","url(https://fonts.gstatic.com/s/inter/v13/abc.woff2)")'),
    });
    expect(problems).toEqual([
      "index.html: external font https://fonts.gstatic.com: bundle the font file in the build",
      "index.html: external font https://fonts.googleapis.com/css2?family=Inter: bundle the font file in the build",
      "index.html: external font //fonts.googleapis.com/css?family=Lato: bundle the font file in the build",
      "assets/index-abc.js: external font https://fonts.gstatic.com/s/inter/v13/abc.woff2: bundle the font file in the build",
      "assets/index-abc.css: external font https://cdn.example.com/game.woff2: bundle the font file in the build",
    ]);
  });

  test("fails on external assets and scripts, but not on links or plain API URLs", () => {
    const problems = checkBuild({
      ...clean(),
      "index.html": page(
        '<script src="https://cdn.example.com/phaser.min.js"></script>',
        '<img src="//cdn.example.com/logo.png"><a href="https://example.com/more.html">More</a>',
      ),
      "assets/index-abc.js": text('load.image("hero","https://cdn.example.com/hero.webp");fetch("https://hub.example.com/api/t")'),
    });
    expect(problems).toEqual([
      "index.html: external asset https://cdn.example.com/phaser.min.js: ship the file inside the build",
      "index.html: external asset //cdn.example.com/logo.png: ship the file inside the build",
      "assets/index-abc.js: external asset https://cdn.example.com/hero.webp: ship the file inside the build",
    ]);
  });

  test("fails over the size limit and names the largest files", () => {
    const limit = MAX_BUILD_MB * 1024 * 1024;
    expect(checkBuild({ ...clean(), "models/big.glb": new Uint8Array(limit - 4096) })).toEqual([]);
    const problems = checkBuild({ ...clean(), "models/big.glb": new Uint8Array(limit), "voice/long.mp3": new Uint8Array(1024 * 1024) });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("build is 13.00 MB, over the 12 MB limit by 1.00 MB; largest files: models/big.glb (12.00 MB), voice/long.mp3 (1.00 MB)");
  });
});
