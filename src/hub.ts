/** The games hub: the list of games, the telemetry collector every game reports to, and /stats. */
export const HUB_URL = "https://minigames.devkit.atmagaming.com";

/**
 * Collector URL baked into a build. Web and itch.io builds default to the hub's collector; itch builds fail when the
 * result is not an https /api/t endpoint, so an itch zip never ships with telemetry off. CrazyGames builds send none.
 */
export function analyticsUrl(target: string, configured: string | undefined) {
  if (target === "crazygames") return configured || undefined;
  const url = configured || `${HUB_URL}/api/t`;
  if (target === "itch" && !/^https:\/\/[^/]+\/api\/t$/.test(url))
    throw new Error(`itch builds need an https collector ending in /api/t, got VITE_ANALYTICS_URL="${url}"`);
  return url;
}
