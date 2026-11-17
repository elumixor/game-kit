import type { KeyValue } from "./storage.ts";

/** localStorage flags: telemetry opt-out and "notice seen". */
export const OPT_OUT_KEY = "mg.telemetry.off";
const SEEN_KEY = "mg.telemetry.notice";

export const telemetryOptedOut = (storage: KeyValue) => storage.get(OPT_OUT_KEY) === "1";

/**
 * First-run notice (not blocking, per CrazyGames' guidance): the anonymous device id counts as
 * personal data under GDPR, so players are told and can opt out. Links to `privacy.html`, shipped
 * next to index.html in every build and served by the hub.
 */
export function showPrivacyNotice(storage: KeyValue) {
  if (typeof document === "undefined" || storage.get(SEEN_KEY) === "1") return;
  const box = document.createElement("div");
  box.setAttribute("role", "status");
  box.style.cssText =
    "position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:10;width:max-content;max-width:min(92vw,460px);box-sizing:border-box;display:flex;gap:10px;align-items:center;" +
    "padding:8px 12px;border-radius:10px;background:rgba(10,8,24,.88);color:#e9e4ff;font:12px/1.35 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
    "box-shadow:0 2px 10px rgba(0,0,0,.4);touch-action:auto;user-select:none";
  const text = document.createElement("span");
  text.innerHTML =
    'We record anonymous gameplay stats (no names, no ads tracking) to make this game better. <a href="privacy.html" target="_blank" rel="noopener" style="color:#9fd8ff">Privacy</a>';
  const button = (label: string, primary: boolean, onClick: () => void) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText = `flex:none;border:0;border-radius:7px;padding:6px 10px;font:inherit;cursor:pointer;${primary ? "background:#e9e4ff;color:#140f33" : "background:transparent;color:#b3abd9;text-decoration:underline"}`;
    b.addEventListener("pointerdown", (e) => e.stopPropagation());
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      storage.set(SEEN_KEY, "1");
      onClick();
      box.remove();
    });
    return b;
  };
  box.append(
    text,
    button("Opt out", false, () => storage.set(OPT_OUT_KEY, "1")),
    button("OK", true, () => {}),
  );
  document.body.appendChild(box);
  // Playing on counts as seen: the notice goes away by itself after 20 s.
  setTimeout(() => {
    if (!box.isConnected) return;
    storage.set(SEEN_KEY, "1");
    box.remove();
  }, 20_000);
}
