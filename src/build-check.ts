/**
 * Checks a finished build against what the portals require (CrazyGames: https://docs.crazygames.com/requirements/technical/):
 * it runs from any sub-folder, asks no other server for fonts or assets, and stays under the size limit.
 */
import { SDK_URL } from "./crazygames.ts";

/** Total size limit of a build, in MB. */
export const MAX_BUILD_MB = 12;

const FONT_FILE = /\.(woff2?|ttf|otf|eot)$/i;
const ASSET_FILE =
  /\.(woff2?|ttf|otf|eot|png|jpe?g|webp|avif|gif|svg|ico|mp3|ogg|wav|m4a|aac|flac|opus|mp4|webm|glb|gltf|bin|json|ktx2|basis|wasm|atlas|fnt|xml|css|m?js)$/i;
const FONT_HOST = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com|typekit\.net|fonts\.bunny\.net|fontshare\.com|fontawesome\.com)$/i;

/** HTML tags that make the browser request their URL (a link the player clicks is not a request). */
const LOADING_TAGS = new Set(["script", "link", "img", "audio", "video", "source", "track", "iframe", "embed", "object", "input"]);
const HTML_TAG = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
const URL_ATTRIBUTE = /\b(src|href|poster|data|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const INLINE_STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
/** A string literal that is a root-relative path to a file: `"/assets/hero.png"`. */
const JS_ABSOLUTE_PATH = /(["'`])(\/(?!\/)[^"'`\s]*)\1/g;
const JS_URL = /https?:\/\/[^\s"'`<>\\)]+/gi;

const isExternal = (url: string) => /^(https?:)?\/\//i.test(url);
const isAbsolute = (url: string) => url.startsWith("/") && !url.startsWith("//");
const pathOf = (url: string) => url.replace(/[?#].*$/, "");

function parse(url: string) {
  try {
    return new URL(url.startsWith("//") ? `https:${url}` : url);
  } catch {
    return undefined;
  }
}

function external(url: string) {
  const parsed = parse(url);
  const font = parsed ? FONT_HOST.test(parsed.hostname) || FONT_FILE.test(parsed.pathname) : false;
  return font ? `external font ${url}: bundle the font file in the build` : `external asset ${url}: ship the file inside the build`;
}

const absolute = (url: string) => `absolute path ${url}: the build runs from a sub-folder, use a relative path`;

function checkCss(css: string) {
  const problems: string[] = [];
  for (const match of css.matchAll(CSS_URL)) {
    const url = match.slice(1).find((group) => group !== undefined) ?? "";
    if (isExternal(url)) problems.push(external(url));
    else if (isAbsolute(url)) problems.push(absolute(url));
  }
  return problems;
}

function checkJs(js: string) {
  const problems: string[] = [];
  for (const [, , path = ""] of js.matchAll(JS_ABSOLUTE_PATH)) if (ASSET_FILE.test(pathOf(path))) problems.push(absolute(path));
  for (const [url] of js.matchAll(JS_URL)) {
    const parsed = parse(url);
    if (!parsed || url === SDK_URL) continue;
    if (FONT_HOST.test(parsed.hostname) || ASSET_FILE.test(parsed.pathname)) problems.push(external(url));
  }
  return problems;
}

function checkHtml(html: string) {
  const problems: string[] = [];
  for (const [, tag = "", attributes = ""] of html.matchAll(HTML_TAG)) {
    for (const [, name = "", ...values] of attributes.matchAll(URL_ATTRIBUTE)) {
      const value = values.find((group) => group !== undefined) ?? "";
      const urls = name.toLowerCase() === "srcset" ? value.split(",").map((candidate) => candidate.trim().split(/\s+/)[0] ?? "") : [value.trim()];
      for (const url of urls) {
        if (isAbsolute(url)) problems.push(absolute(url));
        else if (isExternal(url) && LOADING_TAGS.has(tag.toLowerCase()) && url !== SDK_URL) problems.push(external(url));
      }
    }
  }
  for (const [, css = ""] of html.matchAll(INLINE_STYLE)) problems.push(...checkCss(css));
  for (const [, js = ""] of html.matchAll(INLINE_SCRIPT)) problems.push(...checkJs(js));
  return problems;
}

const CHECKS: [RegExp, (text: string) => string[]][] = [
  [/\.html?$/i, checkHtml],
  [/\.css$/i, checkCss],
  [/\.m?js$/i, checkJs],
];

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

/**
 * Problems that make a portal reject or break the build, one line each; empty when the build is fine.
 * `files` maps the path inside the build to the file's bytes.
 */
export function checkBuild(files: Record<string, Uint8Array>): string[] {
  const problems: string[] = [];
  const decoder = new TextDecoder();
  for (const [path, data] of Object.entries(files)) {
    const check = CHECKS.find(([pattern]) => pattern.test(path))?.[1];
    if (check) for (const problem of new Set(check(decoder.decode(data)))) problems.push(`${path}: ${problem}`);
  }
  const limit = MAX_BUILD_MB * 1024 * 1024;
  const total = Object.values(files).reduce((sum, data) => sum + data.length, 0);
  if (total > limit) {
    const largest = Object.entries(files)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 5)
      .map(([path, data]) => `${path} (${mb(data.length)})`);
    problems.push(`build is ${mb(total)}, over the ${MAX_BUILD_MB} MB limit by ${mb(total - limit)}; largest files: ${largest.join(", ")}`);
  }
  return problems;
}
