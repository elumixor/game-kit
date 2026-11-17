import { type KeyValue, readJson, safeStorage } from "./storage.ts";

/**
 * Minimal gameplay analytics: session and run events tagged with an anonymous player id kept in
 * localStorage, so D1/D7 return can be computed from the raw events (`day` = calendar days since
 * the player was first seen; a D1 return is any session_start with day 1).
 */

export type EventName = "session_start" | "run_start" | "run_end" | "session_end" | (string & {});

export interface AnalyticsEvent {
  name: EventName;
  game: string;
  version: string;
  /** Anonymous player id, stable across sessions on this device. */
  pid: string;
  /** Session id, new on every page load. */
  sid: string;
  /** 1 for the player's first session. */
  session: number;
  /** Local calendar days since the player was first seen (0 = first day). */
  day: number;
  /** Epoch milliseconds. */
  t: number;
  props: Record<string, string | number | boolean>;
}

export interface Sink {
  send(event: AnalyticsEvent): void;
}

export const nullSink: Sink = { send() {} };

export const consoleSink: Sink = {
  send: (event) => console.info(`[analytics] ${event.name}`, event.props, event),
};

/** POSTs each event as JSON. Uses sendBeacon when available so events survive page unload. */
export function httpSink(url: string, transport: { beacon?: (url: string, body: string) => boolean; fetch?: typeof fetch } = {}): Sink {
  const beacon =
    transport.beacon ??
    (typeof navigator !== "undefined" && "sendBeacon" in navigator
      ? (u: string, b: string) => navigator.sendBeacon(u, new Blob([b], { type: "application/json" }))
      : undefined);
  const doFetch = transport.fetch ?? globalThis.fetch?.bind(globalThis);
  return {
    send(event) {
      const body = JSON.stringify(event);
      try {
        if (beacon?.(url, body)) return;
        void doFetch?.(url, { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
      } catch {}
    },
  };
}

interface PlayerRecord {
  id: string;
  firstSeen: number;
  sessions: number;
}

export interface AnalyticsOptions {
  game: string;
  version?: string;
  sink?: Sink;
  storage?: KeyValue;
  now?: () => number;
  uuid?: () => string;
}

const dayNumber = (t: number) => {
  const d = new Date(t);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
};

const randomId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export class Analytics {
  readonly game: string;
  readonly version: string;
  readonly sid: string;
  readonly #sink: Sink;
  readonly #storage: KeyValue;
  readonly #now: () => number;
  readonly #player: PlayerRecord;
  #sessionStartedAt?: number;
  #sessionEnded = false;
  #runStartedAt?: number;
  #runs = 0;
  #best = 0;

  constructor(options: AnalyticsOptions) {
    this.game = options.game;
    this.version = options.version ?? "0";
    this.#sink = options.sink ?? nullSink;
    this.#storage = options.storage ?? safeStorage();
    this.#now = options.now ?? Date.now;
    const uuid = options.uuid ?? randomId;
    this.sid = uuid();
    this.#player = readJson<PlayerRecord>(this.#storage, this.#key) ?? { id: uuid(), firstSeen: this.#now(), sessions: 0 };
  }

  get playerId() {
    return this.#player.id;
  }

  /** Calendar days since first seen. */
  get day() {
    return dayNumber(this.#now()) - dayNumber(this.#player.firstSeen);
  }

  get runs() {
    return this.#runs;
  }

  get #key() {
    return `mg.${this.game}.player`;
  }

  sessionStart(props: AnalyticsEvent["props"] = {}) {
    if (this.#sessionStartedAt !== undefined) return;
    this.#sessionStartedAt = this.#now();
    this.#player.sessions += 1;
    this.#storage.set(this.#key, JSON.stringify(this.#player));
    this.track("session_start", { returning: this.#player.sessions > 1, ...props });
  }

  runStart(props: AnalyticsEvent["props"] = {}) {
    this.#runStartedAt = this.#now();
    this.#runs += 1;
    this.track("run_start", { run: this.#runs, ...props });
  }

  /** Duration is measured from the last runStart, in seconds. */
  runEnd(score: number, props: AnalyticsEvent["props"] = {}) {
    const duration = this.#runStartedAt === undefined ? 0 : (this.#now() - this.#runStartedAt) / 1000;
    this.#runStartedAt = undefined;
    const best = score > this.#best;
    this.#best = Math.max(this.#best, score);
    this.track("run_end", { run: this.#runs, score, duration: Math.round(duration * 10) / 10, best, ...props });
  }

  /** Idempotent: safe to call from both pagehide and visibilitychange. */
  sessionEnd(props: AnalyticsEvent["props"] = {}) {
    if (this.#sessionStartedAt === undefined || this.#sessionEnded) return;
    this.#sessionEnded = true;
    const duration = (this.#now() - this.#sessionStartedAt) / 1000;
    this.track("session_end", { duration: Math.round(duration), runs: this.#runs, ...props });
  }

  track(name: EventName, props: AnalyticsEvent["props"] = {}) {
    this.#sink.send({
      name,
      game: this.game,
      version: this.version,
      pid: this.#player.id,
      sid: this.sid,
      session: this.#player.sessions,
      day: this.day,
      t: this.#now(),
      props,
    });
  }

  /** Sends session_end when the page is closed or hidden for good (pagehide fires reliably on mobile). */
  bindLifecycle(target: Pick<Window, "addEventListener"> = window) {
    target.addEventListener("pagehide", () => this.sessionEnd());
  }
}
