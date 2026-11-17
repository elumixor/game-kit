import { execSync } from "node:child_process";
import type { UserConfig } from "vite";

/** Short git sha of HEAD, "dev" outside git. */
function buildSha() {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "dev";
  }
}

/**
 * Vite config shared by every game: relative asset paths (portals serve from a sub-path), no source
 * maps in the upload. Sets `VITE_BUILD` (git sha) for telemetry.
 */
export function gameViteConfig(): UserConfig {
  process.env.VITE_BUILD ??= buildSha();
  return {
    base: "./",
    build: {
      outDir: "dist",
      emptyOutDir: true,
      target: "es2022",
      assetsInlineLimit: 4096,
      chunkSizeWarningLimit: 2048,
      sourcemap: false,
    },
    server: { host: true, port: Number(process.env.PORT) || 5190, strictPort: true, allowedHosts: true },
    preview: { host: true, port: 4191 },
  };
}
