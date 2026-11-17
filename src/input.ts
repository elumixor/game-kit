import Phaser from "phaser";

export interface OneButtonHandlers {
  down?: () => void;
  up?: () => void;
}

const KEYS = new Set(["Space", "Enter", "NumpadEnter", "ArrowUp", "KeyW", "KeyZ", "KeyX"]);
const CAPTURE = "SPACE,UP,DOWN,LEFT,RIGHT";

/**
 * Collapses every input source (any pointer/touch, space, enter, up, W, Z, X) into a single button:
 * `down` on the first press, `up` once everything is released. Removed with the scene.
 */
export function oneButton(scene: Phaser.Scene, handlers: OneButtonHandlers) {
  const held = new Set<string>();
  const press = (id: string) => {
    if (held.has(id)) return;
    held.add(id);
    if (held.size === 1) handlers.down?.();
  };
  const release = (id: string) => {
    if (!held.delete(id)) return;
    if (held.size === 0) handlers.up?.();
  };

  const onPointerDown = (pointer: Phaser.Input.Pointer) => press(`p${pointer.id}`);
  const onPointerUp = (pointer: Phaser.Input.Pointer) => release(`p${pointer.id}`);
  scene.input.on(Phaser.Input.Events.POINTER_DOWN, onPointerDown);
  scene.input.on(Phaser.Input.Events.POINTER_UP, onPointerUp);
  scene.input.on(Phaser.Input.Events.POINTER_UP_OUTSIDE, onPointerUp);
  scene.input.on(Phaser.Input.Events.GAME_OUT, () => {
    for (const id of [...held]) if (id.startsWith("p")) release(id);
  });

  const keyboard = scene.input.keyboard;
  if (keyboard) {
    keyboard.addCapture(CAPTURE);
    keyboard.on("keydown", (event: KeyboardEvent) => {
      if (KEYS.has(event.code) && !event.repeat) press(event.code);
    });
    keyboard.on("keyup", (event: KeyboardEvent) => release(event.code));
  }

  return {
    get pressed() {
      return held.size > 0;
    },
  };
}
