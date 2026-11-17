import Phaser from "phaser";

export interface CreateGameOptions {
  scenes: Phaser.Types.Scenes.SceneType[];
  backgroundColor: string;
  /** Element id to mount into. */
  parent?: string;
  /** Cap on device pixel ratio: 2 keeps phones crisp without burning fill-rate. */
  maxDpr?: number;
}

/**
 * Starts a Phaser game that fills its parent at device resolution (crisp on retina, any orientation).
 * The canvas is sized in device pixels and CSS-zoomed back down; scenes read `scale.width/height`
 * and listen to the scale manager's `resize` event to lay themselves out.
 */
export function createGame({ scenes, backgroundColor, parent = "game", maxDpr = 2 }: CreateGameOptions) {
  const host = document.getElementById(parent) ?? document.body;
  const dpr = () => Math.min(window.devicePixelRatio || 1, maxDpr);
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
    render: { powerPreference: "high-performance" },
    scale: { mode: Phaser.Scale.NONE, ...size(), zoom: 1 / dpr() },
  });

  let pending = 0;
  const resize = () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const { width, height } = size();
      game.scale.setZoom(1 / dpr());
      game.scale.resize(width, height);
    });
  };
  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", resize);
  window.addEventListener("orientationchange", resize);
  return game;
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
