import Phaser from "phaser";
import { debugLog, debugMode } from "./debug.ts";

export interface CreateGameOptions {
  scenes: Phaser.Types.Scenes.SceneType[];
  backgroundColor: string;
  /** Element id to mount into. */
  parent?: string;
  /** Cap on device pixel ratio: 2 keeps phones crisp without burning fill-rate. */
  maxDpr?: number;
  /** Multisampled WebGL canvas. Sprite-only games can turn it off: texture edges stay smooth and fill cost drops a lot on weak GPUs. */
  msaa?: boolean;
  /** Texture units the batcher binds at once. 1 avoids multi-texture sampler selection, which drops pixels of rotated quads on some GPUs (SwiftShader, mediump). */
  maxTextures?: number;
  /** See-through canvas: nothing is drawn behind the scenes, so whatever sits under the canvas in the page shows. */
  transparent?: boolean;
  /**
   * Adaptive quality, off by default. While the median fps of the last 2 s stays under `minFps`, first drops one of
   * `effects` effect tiers at a time (`qualityLevel()` counts the tiers left, the game emits `quality`), then lowers the
   * render resolution in 0.5 DPR steps down to 1.
   */
  adaptive?: { minFps: number; effects?: number };
}

let current: Phaser.Game | undefined;
let info: { renderer: string; gpu: string } | undefined;
let renderDpr = 1;
let quality = 0;

/** Effect tiers adaptive quality still keeps on: `effects` at start, 0 once all are dropped (or without adaptive quality). */
export function qualityLevel() {
  return quality;
}

/** Renderer of the game made by `createGame`: `webgl` or `canvas`, the GPU string when the browser exposes it, the render DPR and the quality level. */
export function rendererInfo(): { renderer: string; gpu: string; dpr: number; quality: number } {
  if (info) return { ...info, dpr: renderDpr, quality };
  const renderer = current?.renderer;
  if (!renderer) return { renderer: "", gpu: "", dpr: renderDpr, quality };
  let gpu = "";
  if (renderer.type === Phaser.WEBGL)
    try {
      const gl = (renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl;
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "").slice(0, 120);
    } catch {}
  info = { renderer: renderer.type === Phaser.WEBGL ? "webgl" : "canvas", gpu };
  return { ...info, dpr: renderDpr, quality };
}

/**
 * Starts a Phaser game that fills its parent at device resolution (crisp on retina, any orientation).
 * The canvas is sized in device pixels and CSS-zoomed back down; scenes read `scale.width/height`
 * and listen to the scale manager's `resize` event to lay themselves out.
 */
export function createGame({
  scenes,
  backgroundColor,
  parent = "game",
  maxDpr = 2,
  msaa = true,
  maxTextures,
  transparent = false,
  adaptive,
}: CreateGameOptions) {
  const host = document.getElementById(parent) ?? document.body;
  let cap = maxDpr;
  const dpr = () => {
    renderDpr = Math.min(window.devicePixelRatio || 1, cap);
    return renderDpr;
  };
  const size = () => ({ width: Math.max(1, Math.round(host.clientWidth * dpr())), height: Math.max(1, Math.round(host.clientHeight * dpr())) });

  const game = new Phaser.Game({
    type: Phaser.WEBGL,
    parent: host,
    backgroundColor,
    transparent,
    scene: scenes,
    antialias: true,
    disableContextMenu: true,
    input: { activePointers: 3 },
    audio: { noAudio: true },
    banner: false,
    fps: { target: 60, smoothStep: true },
    render: { powerPreference: "high-performance", antialiasGL: msaa, ...(maxTextures ? { maxTextures } : {}) },
    scale: { mode: Phaser.Scale.NONE, ...size(), zoom: 1 / dpr() },
  });

  current = game;
  let pending = 0;
  const resize = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const { width, height } = size();
      // Size first: at zoom 1 `resize` leaves the canvas CSS size alone, and `setZoom` rewrites it from the new size.
      game.scale.resize(width, height);
      game.scale.setZoom(1 / dpr());
    });
  };
  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", resize);
  window.addEventListener("orientationchange", resize);
  // Cover captures (`?debug=cover`) need the full resolution even on a slow machine.
  quality = adaptive?.effects ?? 0;
  if (adaptive && debugMode !== "cover")
    adapt(game, adaptive.minFps, () => {
      if (quality > 0) {
        quality -= 1;
        game.events.emit("quality", quality);
        return true;
      }
      if (dpr() <= 1) return false;
      cap = Math.max(1, renderDpr - 0.5);
      resize();
      return true;
    });
  return game;
}

/** Calls `lower` while the median fps of the last 2 s (checked every 0.5 s, visible tab only) is under `minFps`, then waits 3 s for the change to settle. */
function adapt(game: Phaser.Game, minFps: number, lower: () => boolean) {
  const frames: number[] = [];
  let total = 0;
  let next: number | undefined;
  const reset = () => {
    frames.length = 0;
    total = 0;
  };
  const check = (time: number) => {
    if (document.hidden) {
      reset();
      next = time + 1000;
      return;
    }
    // Clamped so single hitches (loading, GC, scene changes) cannot fill the 2 s window on their own.
    const dt = Math.min(game.loop.rawDelta, 100);
    frames.push(dt);
    total += dt;
    while (frames.length > 1 && total - (frames[0] ?? 0) >= 2000) total -= frames.shift() ?? 0;
    next ??= time + 5000;
    if (time < next) return;
    next = time + 500;
    if (total < 1900) return;
    const median = [...frames].sort((a, b) => a - b)[frames.length >> 1] ?? 0;
    if (1000 / Math.max(1, median) >= minFps) return;
    debugLog("adapt", { at: Math.round(time), median });
    reset();
    if (lower()) next = time + 3000;
    else game.events.off(Phaser.Core.Events.POST_STEP, check);
  };
  game.events.on(Phaser.Core.Events.POST_STEP, check);
}

/** Layout helpers for a scene in device pixels. `u` is one UI unit: 1/720 of the short side. */
export function view(scene: Phaser.Scene) {
  const width = scene.scale.width;
  const height = scene.scale.height;
  const u = Math.min(width, height) / 720;
  return { width, height, cx: width / 2, cy: height / 2, u, portrait: height > width };
}

/** Runs `layout` now and on every resize until the scene shuts down. */
export function onResize(scene: Phaser.Scene, layout: () => void) {
  layout();
  scene.scale.on(Phaser.Scale.Events.RESIZE, layout);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => scene.scale.off(Phaser.Scale.Events.RESIZE, layout));
}
