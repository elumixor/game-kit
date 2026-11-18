import Phaser from "phaser";
import { debugMode } from "./debug.ts";

export interface CreateGameOptions {
  scenes: Phaser.Types.Scenes.SceneType[];
  backgroundColor: string;
  /** Element id to mount into. */
  parent?: string;
  /** Cap on device pixel ratio: 2 keeps phones crisp without burning fill-rate. */
  maxDpr?: number;
  /** Multisampled WebGL canvas. Sprite-only games can turn it off: texture edges stay smooth and fill cost drops a lot on weak GPUs. */
  msaa?: boolean;
  /** Lowers the render resolution (DPR cap, 0.5 steps down to 1) while fps stays under 45 for 2 s. */
  adaptiveDpr?: boolean;
}

let current: Phaser.Game | undefined;
let info: { renderer: string; gpu: string } | undefined;
let renderDpr = 1;

/** Renderer of the game made by `createGame`: `webgl` or `canvas`, the GPU string when the browser exposes it, and the render DPR. */
export function rendererInfo(): { renderer: string; gpu: string; dpr: number } {
  if (info) return { ...info, dpr: renderDpr };
  const renderer = current?.renderer;
  if (!renderer) return { renderer: "", gpu: "", dpr: renderDpr };
  let gpu = "";
  if (renderer.type === Phaser.WEBGL)
    try {
      const gl = (renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl;
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "").slice(0, 120);
    } catch {}
  info = { renderer: renderer.type === Phaser.WEBGL ? "webgl" : "canvas", gpu };
  return { ...info, dpr: renderDpr };
}

/**
 * Starts a Phaser game that fills its parent at device resolution (crisp on retina, any orientation).
 * The canvas is sized in device pixels and CSS-zoomed back down; scenes read `scale.width/height`
 * and listen to the scale manager's `resize` event to lay themselves out.
 */
export function createGame({ scenes, backgroundColor, parent = "game", maxDpr = 2, msaa = true, adaptiveDpr = true }: CreateGameOptions) {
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
    scene: scenes,
    antialias: true,
    disableContextMenu: true,
    input: { activePointers: 3 },
    audio: { noAudio: true },
    banner: false,
    fps: { target: 60, smoothStep: true },
    render: { powerPreference: "high-performance", antialiasGL: msaa },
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
  if (adaptiveDpr && debugMode !== "cover")
    adaptResolution(game, () => {
      if (dpr() <= 1) return false;
      cap = Math.max(1, renderDpr - 0.5);
      resize();
      return true;
    });
  return game;
}

/** Calls `lower` after 2 s under 45 fps (checked every 0.5 s, visible tab only), then waits 3 s for the new resolution to settle. */
function adaptResolution(game: Phaser.Game, lower: () => boolean) {
  let slow = 0;
  let next: number | undefined;
  const check = (time: number) => {
    next ??= time + 3000;
    if (time < next || document.hidden) return;
    next = time + 500;
    slow = game.loop.actualFps < 45 ? slow + 1 : 0;
    if (slow < 4) return;
    slow = 0;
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
