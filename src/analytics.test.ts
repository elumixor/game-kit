import { describe, expect, test } from "bun:test";
import { Analytics, type AnalyticsEvent, httpSink } from "./analytics.ts";
import { memoryStorage } from "./storage.ts";

const DAY = 86_400_000;

function setup(start = new Date(2026, 0, 10, 12).getTime(), storage = memoryStorage()) {
  const events: AnalyticsEvent[] = [];
  let now = start;
  let n = 0;
  const make = () => new Analytics({ game: "test", version: "1.0.0", storage, sink: { send: (e) => events.push(e) }, now: () => now, uuid: () => `id-${++n}` });
  return { events, storage, make, advance: (ms: number) => void (now += ms) };
}

describe("Analytics", () => {
  test("first session emits session_start with a new player id on day 0", () => {
    const { events, make } = setup();
    const a = make();
    a.sessionStart({ host: "dev" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ name: "session_start", game: "test", version: "1.0.0", session: 1, day: 0, props: { returning: false, host: "dev" } });
    expect(events[0]?.pid).toBe(a.playerId);
  });

  test("player id persists across sessions and day counts calendar days", () => {
    const { events, make, advance } = setup();
    const first = make();
    first.sessionStart();
    advance(DAY);
    const second = make();
    second.sessionStart();
    advance(6 * DAY);
    const third = make();
    third.sessionStart();
    expect(second.playerId).toBe(first.playerId);
    expect(third.playerId).toBe(first.playerId);
    expect(events.map((e) => [e.session, e.day, e.props.returning])).toEqual([
      [1, 0, false],
      [2, 1, true],
      [3, 7, true],
    ]);
    expect(new Set(events.map((e) => e.sid)).size).toBe(3);
  });

  test("run_end reports score, duration in seconds and best flag", () => {
    const { events, make, advance } = setup();
    const a = make();
    a.sessionStart();
    a.runStart();
    advance(42_345);
    a.runEnd(120);
    a.runStart();
    advance(10_000);
    a.runEnd(80);
    const ends = events.filter((e) => e.name === "run_end");
    expect(ends[0]?.props).toMatchObject({ run: 1, score: 120, duration: 42.3, best: true });
    expect(ends[1]?.props).toMatchObject({ run: 2, score: 80, duration: 10, best: false });
    expect(events.filter((e) => e.name === "run_start").map((e) => e.props.run)).toEqual([1, 2]);
  });

  test("session_end is sent once, with duration and run count", () => {
    const { events, make, advance } = setup();
    const a = make();
    a.sessionEnd();
    expect(events).toHaveLength(0);
    a.sessionStart();
    a.runStart();
    a.runEnd(5);
    advance(65_000);
    a.sessionEnd();
    a.sessionEnd();
    const ends = events.filter((e) => e.name === "session_end");
    expect(ends).toHaveLength(1);
    expect(ends[0]?.props).toMatchObject({ duration: 65, runs: 1 });
  });

  test("corrupt storage starts a fresh player", () => {
    const storage = memoryStorage();
    storage.set("mg.test.player", "{not json");
    const { make } = setup(undefined, storage);
    const a = make();
    a.sessionStart();
    expect(a.playerId).toBe("id-2");
  });

  test("bindLifecycle ends the session on pagehide", () => {
    const { events, make } = setup();
    const a = make();
    a.sessionStart();
    const listeners: Record<string, () => void> = {};
    a.bindLifecycle({ addEventListener: ((type: string, fn: () => void) => void (listeners[type] = fn)) as Window["addEventListener"] });
    listeners.pagehide?.();
    expect(events.at(-1)?.name).toBe("session_end");
  });
});

describe("httpSink", () => {
  const event = { name: "run_end", game: "g", version: "1", pid: "p", sid: "s", session: 1, day: 0, t: 0, props: { score: 1 } } satisfies AnalyticsEvent;

  test("prefers sendBeacon", () => {
    const sent: [string, string][] = [];
    let fetched = 0;
    httpSink("https://x.test/e", {
      beacon: (u, b) => (sent.push([u, b]), true),
      fetch: (async () => (fetched++, new Response())) as unknown as typeof fetch,
    }).send(event);
    expect(sent).toEqual([["https://x.test/e", JSON.stringify(event)]]);
    expect(fetched).toBe(0);
  });

  test("falls back to fetch POST when beacon is refused", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    httpSink("https://x.test/e", {
      beacon: () => false,
      fetch: (async (u: string, init?: RequestInit) => (calls.push([u, init]), new Response())) as unknown as typeof fetch,
    }).send(event);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify(event), keepalive: true });
  });

  test("never throws when transport fails", () => {
    const sink = httpSink("https://x.test/e", {
      beacon: () => {
        throw new Error("boom");
      },
    });
    expect(() => sink.send(event)).not.toThrow();
  });
});
