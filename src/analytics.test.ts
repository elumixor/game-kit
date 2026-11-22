import { expect, test } from "bun:test";
import { Analytics, type AnalyticsEvent } from "./analytics.ts";
import { memoryStorage } from "./storage.ts";

/** A window whose tab can be hidden, shown and closed. */
function fakeWindow() {
  const doc = new EventTarget() as EventTarget & { visibilityState: string };
  doc.visibilityState = "visible";
  const win = Object.assign(new EventTarget(), { document: doc });
  const set = (state: string) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return { win: win as unknown as Window, hide: () => set("hidden"), show: () => set("visible"), close: () => win.dispatchEvent(new Event("pagehide")) };
}

function setup() {
  const events: AnalyticsEvent[] = [];
  const flushes: boolean[] = [];
  const sink = { send: (e: AnalyticsEvent) => void events.push(e), flush: (final?: boolean) => void flushes.push(Boolean(final)) };
  const analytics = new Analytics({ game: "g", version: "1.2.3", sink, storage: memoryStorage() });
  const tab = fakeWindow();
  analytics.bindLifecycle(tab.win);
  analytics.sessionStart();
  analytics.runStart();
  let score = 0;
  analytics.runProps = () => ({ score, level: 2 });
  return { events, flushes, analytics, tab, setScore: (s: number) => void (score = s) };
}

test("analytics: hiding the tab mid-run beacons session_end with the run's current values", () => {
  const { events, flushes, tab, setScore } = setup();
  setScore(7);
  tab.hide();
  tab.close();
  const ends = events.filter((e) => e.name === "session_end");
  expect(ends.length).toBe(1);
  expect(ends[0]?.props).toMatchObject({ inRun: true, score: 7, level: 2, reason: "hidden" });
  expect(ends[0]?.version).toBe("1.2.3");
  expect(flushes).toContain(true);
});

test("analytics: coming back resumes the session, and a second hide ends it again", () => {
  const { events, analytics, tab } = setup();
  tab.hide();
  tab.show();
  analytics.runEnd(9, { level: 3 });
  tab.hide();
  expect(events.map((e) => e.name).filter((n) => n.startsWith("session_") || n.startsWith("run_"))).toEqual([
    "session_start",
    "run_start",
    "session_end",
    "session_resume",
    "run_end",
    "session_end",
  ]);
  expect(events.at(-1)?.props.inRun).toBe(false);
});
