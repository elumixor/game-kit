import type { UserConfig } from "vite";

/**
 * Vite config shared by every game: relative asset paths (portals serve from a sub-path), no source
 * maps in the upload.
 */
export function gameViteConfig(): UserConfig {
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
