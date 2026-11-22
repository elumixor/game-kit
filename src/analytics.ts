import { OPT_OUT_KEY } from "./privacy.ts";
import { type KeyValue, readJson, safeStorage } from "./storage.ts";

/**
 * Gameplay telemetry: session, run and game events tagged with an anonymous player id kept in
 * localStorage, so retention, retries and difficulty can be computed from the raw events (`day` =
 * calendar days since the player was first seen; a D1 return is any session_start with day 1).
 * No personal data: no names, emails, IPs or free text, only game state.
 */

export type EventName =
  | "session_start"
  | "session_end"
  | "session_resume"
  | "run_start"
  | "run_end"
  | "retry"
  | "first_goal"
  | "choice"
  | "pause"
  | "quit"
  | "menu"
  | "ad"
  | "fps"
  | "sample"
  | (string & {});

export type Props = Record<string, string | number | boolean>;

export interface AnalyticsEvent {
  name: EventName;
  game: string;
  version: string;
  /** Short git sha of the build. */
  build: string;
  /** Playtest channel of the session (`?src=` or the host). */
  src?: string;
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
  props: Props;
}

export interface Sink {
  send(event: AnalyticsEvent): void;
  /** Sends whatever is queued now (page is being hidden or closed). */
  flush?(final?: boolean): void;
}

export const nullSink: Sink = { send() {} };

export const consoleSink: Sink = {
  send: (event) => console.info(`[telemetry] ${event.name}`, event.props),
};

export const teeSink = (...sinks: Sink[]): Sink => ({
  send: (event) => {
    for (const sink of sinks) sink.send(event);
  },
  flush: (final) => {
    for (const sink of sinks) sink.flush?.(final);
  },
});

export interface BatchOptions {
  storage?: KeyValue;
  /** Game id: each game keeps its own queue, so games sharing an origin never send each other's events. */
  game?: string;
  /** Flush after this many queued events. */
  maxBatch?: number;
  /** Flush at least this often while events are queued. */
  intervalMs?: number;
  /** Events kept while offline; the oldest are dropped past this. */
  maxQueue?: number;
}

/** Pre-0.3 queue shared by every game on the origin: each game takes its own events out of it once. */
const LEGACY_QUEUE_KEY = "mg.telemetry.queue";

/**
 * Batches events and POSTs them as a JSON array. Unsent events live in localStorage, so a failed
 * request or a closed tab only delays them to the next page load. Never throws, never awaits on the
 * game's thread. Body is sent as text/plain so cross-origin collectors need no CORS preflight.
 */
export function batchSink(url: string, { storage = safeStorage(), game, maxBatch = 20, intervalMs = 10_000, maxQueue = 500 }: BatchOptions = {}): Sink {
  const queueKey = game ? `mg.${game}.telemetry.queue` : LEGACY_QUEUE_KEY;
  let queue: AnalyticsEvent[] = readJson<AnalyticsEvent[]>(storage, queueKey) ?? [];
  if (game) {
    const legacy = readJson<AnalyticsEvent[]>(storage, LEGACY_QUEUE_KEY) ?? [];
    const mine = legacy.filter((e) => e.game === game);
    if (mine.length) {
      queue = [...mine, ...queue].slice(-maxQueue);
      storage.set(LEGACY_QUEUE_KEY, JSON.stringify(legacy.filter((e) => e.game !== game)));
      storage.set(queueKey, JSON.stringify(queue));
    }
  }
  let inFlight = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => storage.set(queueKey, JSON.stringify(queue));
  const post = (events: AnalyticsEvent[], final: boolean) => {
    const body = JSON.stringify(events);
    if (final && typeof navigator !== "undefined" && navigator.sendBeacon?.(url, new Blob([body], { type: "text/plain" }))) return Promise.resolve(true);
    return fetch(url, { method: "POST", body, headers: { "content-type": "text/plain" }, keepalive: body.length < 60_000 })
      .then((r) => r.ok)
      .catch(() => false);
  };
  const flush = (final = false) => {
    clearTimeout(timer);
    timer = undefined;
    const batch = queue.slice(inFlight);
    if (!batch.length || (inFlight && !final)) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return schedule();
    inFlight = queue.length;
    void post(batch, final).then((ok) => {
      if (ok) {
        queue = queue.slice(inFlight);
        save();
      }
      inFlight = 0;
      if (queue.length) schedule();
    });
  };
  const schedule = () => {
    timer ??= setTimeout(() => flush(), intervalMs);
  };
  if (queue.length) schedule();
  return {
    send(event) {
      try {
        if (storage.get(OPT_OUT_KEY) === "1") {
          if (queue.length) storage.set(queueKey, "[]");
          queue = [];
          return;
        }
        queue.push(event);
        if (queue.length > maxQueue) queue = queue.slice(queue.length - maxQueue);
        save();
        if (queue.length - inFlight >= maxBatch) flush();
        else schedule();
      } catch {}
    },
    flush,
  };
}

interface PlayerRecord {
  id: string;
  firstSeen: number;
  sessions: number;
  goals?: string[];
}

export interface AnalyticsOptions {
  game: string;
  version?: string;
  build?: string;
  /** Playtest channel stamped on every event. */
  src?: string;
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
const round1 = (n: number) => Math.round(n * 10) / 10;

export class Analytics {
  readonly game: string;
  readonly version: string;
  readonly build: string;
  readonly src: string | undefined;
  readonly sid: string;
  readonly #sink: Sink;
  readonly #storage: KeyValue;
  readonly #now: () => number;
  readonly #player: PlayerRecord;
  readonly #sessionGoals = new Set<string>();
  #sessionStartedAt?: number;
  #sessionEnded = false;
  #runStartedAt?: number;
  #lastRunEndAt?: number;
  #runs = 0;
  #best = 0;
  /** The run's current values (score, level, ...), sent with a session_end that cuts a run short. */
  runProps: () => Props = () => ({});

  constructor(options: AnalyticsOptions) {
    this.game = options.game;
    this.version = options.version ?? "0";
    this.build = options.build ?? "dev";
    this.src = options.src;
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

  /** Seconds since the current run started (0 between runs). */
  get runTime() {
    return this.#runStartedAt === undefined ? 0 : (this.#now() - this.#runStartedAt) / 1000;
  }

  get #key() {
    return `mg.${this.game}.player`;
  }

  #save() {
    this.#storage.set(this.#key, JSON.stringify(this.#player));
  }

  sessionStart(props: Props = {}) {
    if (this.#sessionStartedAt !== undefined) return;
    this.#sessionStartedAt = this.#now();
    this.#player.sessions += 1;
    this.#save();
    this.track("session_start", { returning: this.#player.sessions > 1, ...props });
  }

  /** A run after an earlier one in this session also sends `retry` with the seconds since that run ended. */
  runStart(props: Props = {}) {
    const now = this.#now();
    if (this.#lastRunEndAt !== undefined) this.track("retry", { run: this.#runs + 1, delay: round1((now - this.#lastRunEndAt) / 1000) });
    this.#lastRunEndAt = undefined;
    this.#runStartedAt = now;
    this.#runs += 1;
    this.track("run_start", { run: this.#runs, ...props });
  }

  /** Duration is measured from the last runStart, in seconds. Put `cause` and the level/wave reached in props. */
  runEnd(score: number, props: Props = {}) {
    const duration = this.runTime;
    this.#runStartedAt = undefined;
    this.#lastRunEndAt = this.#now();
    const best = score > this.#best;
    this.#best = Math.max(this.#best, score);
    this.track("run_end", { run: this.#runs, score, duration: round1(duration), best, ...props });
  }

  /**
   * A milestone reached for the first time this session (e.g. "first_kill", "level_2"). `ever` says
   * whether this player never reached it before on this device. Repeats in the same session are dropped.
   */
  firstGoal(goal: string, props: Props = {}) {
    if (this.#sessionGoals.has(goal)) return;
    this.#sessionGoals.add(goal);
    this.#player.goals ??= [];
    const goals = this.#player.goals;
    const ever = !goals.includes(goal);
    if (ever) {
      goals.push(goal);
      this.#save();
    }
    const sinceSession = this.#sessionStartedAt === undefined ? 0 : (this.#now() - this.#sessionStartedAt) / 1000;
    this.track("first_goal", { goal, ever, sinceSession: round1(sinceSession), sinceRun: round1(this.runTime), ...props });
  }

  /**
   * Idempotent: safe to call from both pagehide and visibilitychange. Sent when the tab hides, as
   * closing it may send nothing: a run in progress goes with its current values (runProps).
   */
  sessionEnd(props: Props = {}) {
    if (this.#sessionStartedAt === undefined || this.#sessionEnded) return;
    this.#sessionEnded = true;
    const duration = (this.#now() - this.#sessionStartedAt) / 1000;
    const inRun = this.#runStartedAt !== undefined;
    const run = inRun ? this.runProps() : {};
    this.track("session_end", { ...run, duration: Math.round(duration), runs: this.#runs, inRun, runTime: round1(this.runTime), ...props });
    this.#sink.flush?.(true);
  }

  /**
   * The tab shows again after a session_end: the session (and any run) goes on. session_resume
   * withdraws that session_end, so the report counts the run once, by its later end.
   */
  sessionResume() {
    if (!this.#sessionEnded) return;
    this.#sessionEnded = false;
    this.track("session_resume", { inRun: this.#runStartedAt !== undefined });
  }

  track(name: EventName, props: Props = {}) {
    this.#sink.send({
      name,
      game: this.game,
      version: this.version,
      build: this.build,
      ...(this.src ? { src: this.src } : {}),
      pid: this.#player.id,
      sid: this.sid,
      session: this.#player.sessions,
      day: this.day,
      t: this.#now(),
      props,
    });
  }

  /** Sends session_end (beaconed) when the page hides or closes, session_resume when it shows again. */
  bindLifecycle(target: Window = window) {
    target.addEventListener("pagehide", () => this.sessionEnd({ reason: "pagehide" }));
    target.document?.addEventListener("visibilitychange", () => {
      if (target.document.visibilityState === "hidden") this.sessionEnd({ reason: "hidden" });
      else this.sessionResume();
    });
  }
}
