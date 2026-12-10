#!/usr/bin/env bun
/**
 * `game-kit build [--target crazygames|itch|web] [--ads] [--freeze "<reason>"] [--unfreeze]`, run in a game's repo:
 * production build plus an upload-ready zip.
 * Builds ship without ads: only CrazyGames serves them, and not in Basic Launch, where a rewarded button that does
 * nothing fails QA. `--ads` on the crazygames target keeps midgame and rewarded ads for Full Launch.
 * Output: build/<name>/ (index.html at root, relative paths) and build/<name>.zip, where <name> is the game for the
 * default crazygames target (no telemetry leaves the page) and <game>-<target> otherwise (telemetry goes to the hub's
 * collector, or VITE_ANALYTICS_URL when set). `--target web` also leaves the files in `site/` for `devkit deploy`.
 * A build of any target fails, and writes no output, when it has absolute paths, external font or asset URLs, or is
 * over 12 MB (see src/build-check.ts).
 *
 * `--freeze` pins the game while it is in a portal test: frozen.json records the version and commit, and later builds
 * (and `game-kit check`) fail while the repo differs from it.
 *
 * `game-kit check`: fails when a frozen game changed since its frozen commit.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { zipSync } from "fflate";
import { checkBuild } from "../src/build-check.ts";
import { adsInBuild } from "../src/crazygames.ts";
import { analyticsUrl } from "../src/hub.ts";

const root = process.cwd();
const command = process.argv[2];
const flag = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? "") : undefined;
};
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: string; gameKit?: { budgetMb?: number } };
const game = (pkg.name ?? basename(root)).replace(/^@[^/]+\//, "").replace(/^game-/, "");

interface Frozen {
  version: string;
  sha: string;
  reason: string;
  at: string;
}
const frozenPath = join(root, "frozen.json");
const readFrozen = () => (existsSync(frozenPath) ? (JSON.parse(readFileSync(frozenPath, "utf8")) as Frozen) : undefined);
/** Files that differ from the frozen commit (committed or not), frozen.json aside. */
function frozenChanges(frozen: Frozen) {
  const out = Bun.spawnSync(["git", "diff", "--name-only", frozen.sha, "--", ".", ":!frozen.json"], { cwd: root });
  if (out.exitCode !== 0) return [`git diff failed: ${out.stderr.toString().trim()}`];
  return out.stdout.toString().split("\n").filter(Boolean);
}
function failIfChanged() {
  const frozen = readFrozen();
  if (!frozen) return;
  const changed = frozenChanges(frozen);
  if (!changed.length) return console.log(`${game}: frozen at ${frozen.version} (${frozen.sha}), unchanged`);
  console.error(
    `${game} is frozen at ${frozen.version} (${frozen.sha}) for "${frozen.reason}", but changed since:\n  ${changed.join("\n  ")}\nRevert, or pass --unfreeze.`,
  );
  process.exit(1);
}

if (command === "check") {
  failIfChanged();
  process.exit(0);
}

const target = flag("target") || "crazygames";
if (command !== "build" || !["crazygames", "itch", "web"].includes(target)) {
  console.error('Usage: game-kit build [--target crazygames|itch|web] [--ads] [--freeze "<reason>"] [--unfreeze]\n       game-kit check');
  process.exit(1);
}

if (process.argv.includes("--unfreeze")) rmSync(frozenPath, { force: true });
failIfChanged();

const env: Record<string, string | undefined> = { ...process.env, VITE_TARGET: target };
try {
  env.VITE_ANALYTICS_URL = analyticsUrl(target, env.VITE_ANALYTICS_URL);
} catch (e) {
  console.error(`\n${(e as Error).message}\n`);
  process.exit(1);
}
if (!adsInBuild(target, process.argv.includes("--ads"))) env.VITE_ADS = "off";
const vite = Bun.spawn(["bunx", "vite", "build"], { cwd: root, stdout: "inherit", stderr: "inherit", env });
if ((await vite.exited) !== 0) process.exit(1);

const built = join(root, "dist");
// Privacy policy next to index.html: the in-game notice links to it.
writeFileSync(join(built, "privacy.html"), readFileSync(join(import.meta.dir, "../privacy.html")));
const name = target === "crazygames" ? game : `${game}-${target}`;
const outDir = join(root, "build");
const out = join(outDir, name);

const files: Record<string, Uint8Array> = {};
const walk = (dir: string) => {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path);
    else if (!entry.startsWith(".")) files[relative(built, path)] = new Uint8Array(readFileSync(path));
  }
};
walk(built);

if (!files["index.html"]) throw new Error("dist has no index.html at its root");
const zipPath = join(outDir, `${name}.zip`);
const zip = zipSync(files, { level: 9 });

const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
const total = Object.values(files).reduce((sum, f) => sum + f.length, 0);
const budget = (pkg.gameKit?.budgetMb ?? 5) * 1024 * 1024;
console.log(
  `\n${name} build (target ${target}, ads ${env.VITE_ADS === "off" ? "off" : "on"}, telemetry ${target === "crazygames" && env.VITE_TELEMETRY !== "on" ? "off" : env.VITE_ANALYTICS_URL || "off"})`,
);
for (const [path, data] of Object.entries(files).sort((a, b) => b[1].length - a[1].length)) console.log(`  ${kb(data.length).padStart(10)}  ${path}`);
console.log(`  ${"-".repeat(10)}\n  ${kb(total).padStart(10)}  total (${Object.keys(files).length} files)`);
console.log(`  ${kb(zip.length).padStart(10)}  ${relative(root, zipPath)}`);
if (total > budget) console.warn(`\nOver the ${budget / 1024 / 1024} MB budget by ${kb(total - budget)}`);

const problems = checkBuild(files);
if (problems.length) {
  console.error(`\n${name} build failed the portal check, nothing written:\n  ${problems.join("\n  ")}\n`);
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
for (const [path, data] of Object.entries(files)) {
  mkdirSync(join(out, path, ".."), { recursive: true });
  writeFileSync(join(out, path), data);
}
writeFileSync(zipPath, zip);
if (target === "web") {
  rmSync(join(root, "site"), { recursive: true, force: true });
  cpSync(out, join(root, "site"), { recursive: true });
}

const freezeReason = flag("freeze");
if (freezeReason !== undefined) {
  const version = (readFileSync(join(root, "src/config.ts"), "utf8").match(/version: "([^"]+)"/) ?? [])[1] ?? "?";
  const sha = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: root }).stdout.toString().trim();
  writeFileSync(frozenPath, `${JSON.stringify({ version, sha, reason: freezeReason || "portal test", at: new Date().toISOString().slice(0, 10) }, null, 2)}\n`);
  console.log(`\nFroze ${game} at ${version} (${sha}). Commit frozen.json; unfreeze with --unfreeze.`);
}
