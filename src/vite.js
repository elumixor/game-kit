// Plain JS: Vite loads its config through Node, which refuses to strip types inside node_modules.
import { execSync } from "node:child_process";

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

/** Stamps `<meta name="build">` with the git sha; the dev server reads HEAD on every page load. */
function buildStamp() {
  return {
    name: "build-stamp",
    transformIndexHtml(_html, ctx) {
      const sha = ctx.server ? buildSha() : (process.env.VITE_BUILD ?? "dev");
      return [{ tag: "meta", attrs: { name: "build", content: sha }, injectTo: "head" }];
    },
  };
}

/**
 * Vite config shared by every game: relative asset paths (portals serve from a sub-path), no source
 * maps in the upload. Sets `VITE_BUILD` (git sha) for telemetry.
 * @returns {import("vite").UserConfig}
 */
export function gameViteConfig() {
  process.env.VITE_BUILD ??= buildSha();
  return {
    base: "./",
    plugins: [buildStamp()],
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
