import type { Props } from "./analytics.ts";

/** Seconds without any player input before the time counts as idle. */
const IDLE_AFTER_S = 1;
/** Idle share is also measured from this run time on, when the game should demand input. */
const LATE_FROM_S = 120;

const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/**
 * How much the player drives the run: idle time while alive, time without movement, distance and
 * damage dealt while idle vs moving. Feed it every frame of live (unpaused, alive) play.
 */
export class Agency {
  #t = 0;
  #sinceInput = 0;
  #idle = 0;
  #still = 0;
  #distance = 0;
  #dmgIdle = 0;
  #dmgMoving = 0;
  #lateT = 0;
  #lateIdle = 0;
  #moving = false;
  #window = { t: 0, idle: 0, distance: 0 };

  /** Player gave input this frame (key held, pointer down, tap, button). */
  input() {
    this.#sinceInput = 0;
  }

  /** One frame of live play: `moving` = the player is moving by their own input, `distance` = how far. */
  tick(dt: number, moving: boolean, distance = 0) {
    this.#t += dt;
    this.#sinceInput += dt;
    this.#moving = moving;
    const idle = this.#sinceInput > IDLE_AFTER_S ? dt : 0;
    this.#idle += idle;
    if (!moving) this.#still += dt;
    this.#distance += distance;
    this.#window.t += dt;
    this.#window.idle += idle;
    this.#window.distance += distance;
    if (this.#t >= LATE_FROM_S) {
      this.#lateT += dt;
      this.#lateIdle += idle;
    }
  }

  /** Damage the player dealt, split by whether they were moving at the time. */
  damage(amount: number) {
    if (this.#moving) this.#dmgMoving += amount;
    else this.#dmgIdle += amount;
  }

  /** Since the previous sample: `noInput` seconds idle and distance `moved`. Resets the window. */
  sample(): Props {
    const out = { noInput: r1(this.#window.idle), moved: Math.round(this.#window.distance) };
    this.#window = { t: 0, idle: 0, distance: 0 };
    return out;
  }

  /** Run totals for run_end. `idleLatePct` = idle share after minute 2 (-1 when the run was shorter). */
  summary(): Props {
    const min = this.#t / 60;
    return {
      idleS: Math.round(this.#idle),
      idlePct: pct(this.#idle, this.#t),
      noMovePct: pct(this.#still, this.#t),
      distPerMin: min > 0 ? Math.round(this.#distance / min) : 0,
      dmgIdle: Math.round(this.#dmgIdle),
      dmgMoving: Math.round(this.#dmgMoving),
      idleLatePct: this.#lateT > 0 ? pct(this.#lateIdle, this.#lateT) : -1,
    };
  }
}
