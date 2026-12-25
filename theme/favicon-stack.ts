/**
 * Production favicon stack generator & idempotent HTML head injector for pens.
 *
 * Implements the locked 04 Isometric Monolith grammar (30 deg axonometric):
 *   - pens    -> iso-plaza (3x3 isometric lattice)
 *   - pen     -> open-slab (hollow isometric frame)
 *   - product -> monolith-cube (solid faceted 3D cube)
 *   - agent   -> iso-pylon (floating octahedron)
 *
 * Edge cases covered:
 *   - Adaptive prefers-color-scheme SVG contrast for light and dark browser tabs
 *   - Multi-size ICO (16x16 + 32x32 + 48x48) with PNG payloads
 *   - Opaque #0b0e14 apple-touch-icon.png (180x180) so iOS never adds borders
 *   - Maskable safe-zone PNGs (192x192 & 512x512) with ~22% inset padding
 *   - Subpath-safe site.webmanifest (start_url + icons[].src resolve cleanly)
 *   - Unknown pen fallback to control-plane (#5ad1c4)
 *   - Idempotent <head> injection (handles missing <head>, strips duplicates,
 *     skips redirect-only stubs)
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_DIAMOND_COLOR,
  DIAMOND_TINT_INNER,
  DIAMOND_TINT_OUTER,
  PEN_DIAMONDS,
  PENS_MAINLINE,
  tintHex,
} from "./tokens.schema.ts";

export type IsoRole = "pens" | "pen" | "product" | "agent";
export type IconThemeMode = "auto" | "dark" | "light";

export const ISO_ROLES: readonly IsoRole[] = ["pens", "pen", "product", "agent"] as const;
export const ISO_BG_HEX = PENS_MAINLINE.colors.background; // #0b0e14

export const ISO_ROLE_LABELS: Record<IsoRole, string> = {
  pens: "iso plaza",
  pen: "open slab",
  product: "monolith cube",
  agent: "iso pylon",
};

export function shadeHex(hex: string, amount: number): string {
  const h = hex.replace("#", "");
  return (
    "#" +
    [0, 2, 4]
      .map((i) => {
        const c = parseInt(h.slice(i, i + 2), 16);
        return Math.max(0, Math.floor(c * (1 - amount)))
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

export function resolvePenColor(pen: string): { pen: string; color: string; fallback: boolean } {
  const clean = String(pen || "").trim().toLowerCase();
  const known = Object.prototype.hasOwnProperty.call(PEN_DIAMONDS, clean);
  return {
    pen: known ? clean : clean || "control-plane",
    color: known ? PEN_DIAMONDS[clean] : DEFAULT_DIAMOND_COLOR,
    fallback: !known,
  };
}

export function normalizeIsoRole(raw?: string | null): IsoRole {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "pens" || s === "plaza" || s === "iso-plaza") return "pens";
  if (s === "pen" || s === "slab" || s === "open-slab") return "pen";
  if (s === "agent" || s === "pylon" || s === "iso-pylon" || s === "hexagon") return "agent";
  return "product";
}

function isoInnerPaths(role: IsoRole, outerExpr: string, innerExpr: string, useClasses: boolean): string {
  const so = useClasses ? 'class="iso-o"' : `stroke="${outerExpr}"`;
  const si = useClasses ? 'class="iso-i"' : `stroke="${innerExpr}"`;
  const fo = useClasses ? 'class="iso-fo"' : `fill="${outerExpr}"`;
  const fi = useClasses ? 'class="iso-fi"' : `fill="${innerExpr}"`;
  if (role === "pens") {
    return (
      `<path d="M12 3L21 8.2L12 13.4L3 8.2Z" ${so} ${fi} stroke-width="1.6" fill-opacity="0.22"/>` +
      `<path d="M3 12.2L12 17.4L21 12.2" ${si} stroke-width="1.35"/>` +
      `<path d="M3 16.2L12 21.4L21 16.2" ${so} stroke-width="1.35" opacity="0.68"/>` +
      `<path d="M9 4.7L18 9.9M6 6.5L15 11.7M15 4.7L6 9.9M18 6.5L9 11.7" ${si} stroke-width="0.9" opacity="0.72"/>`
    );
  }
  if (role === "pen") {
    return (
      `<path d="M12 6.5L21 11.5L12 16.5L3 11.5Z" ${so} ${fi} stroke-width="2" fill-opacity="0.28"/>` +
      `<path d="M3 11.5V14.5L12 19.5L21 14.5V11.5" ${si} stroke-width="1.6"/>`
    );
  }
  if (role === "agent") {
    return (
      `<path d="M12 2L18.5 12L12 22L5.5 12Z" ${so} stroke-width="1.85"/>` +
      `<path d="M12 2L18.5 12L12 14.5Z" ${fi} opacity="0.76"/>` +
      `<path d="M12 2L5.5 12L12 14.5Z" ${fo} opacity="0.42"/>` +
      `<path d="M5.5 12L12 14.5L18.5 12M12 2V22" ${si} stroke-width="1.15" opacity="0.88"/>`
    );
  }
  // product -> monolith cube
  return (
    `<path d="M12 2.5L20.5 7.4L12 12.3L3.5 7.4Z" ${fi} opacity="0.78"/>` +
    `<path d="M3.5 7.4L12 12.3V21.5L3.5 16.6Z" ${fi} opacity="0.38"/>` +
    `<path d="M20.5 7.4L12 12.3V21.5L20.5 16.6Z" ${fo} opacity="0.18"/>` +
    `<path d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4Z" ${so} stroke-width="1.9"/>` +
    `<path d="M3.5 7.4L12 12.3L20.5 7.4M12 12.3V21.5" ${si} stroke-width="1.2"/>`
  );
}

export interface IsoSvgResult {
  svg: string;
  pen: string;
  role: IsoRole;
  color: string;
  fallback: boolean;
  darkOuter: string;
  darkInner: string;
  lightOuter: string;
  lightInner: string;
  theme: IconThemeMode;
}

export function renderIsoSvg(
  pen: string,
  roleInput?: string | null,
  opts?: { theme?: IconThemeMode }
): IsoSvgResult {
  const { pen: resolvedPen, color, fallback } = resolvePenColor(pen);
  const role = normalizeIsoRole(roleInput);
  const theme: IconThemeMode = opts?.theme ?? "auto";
  const darkOuter = tintHex(color, DIAMOND_TINT_OUTER);
  const darkInner = tintHex(color, DIAMOND_TINT_INNER);
  const lightOuter = shadeHex(color, 0.36);
  const lightInner = shadeHex(color, 0.16);

  if (theme === "auto") {
    const style =
      `<style>` +
      `.iso-o{stroke:${darkOuter}}` +
      `.iso-i{stroke:${darkInner}}` +
      `.iso-fo{fill:${darkOuter}}` +
      `.iso-fi{fill:${darkInner}}` +
      `@media (prefers-color-scheme:light){` +
      `.iso-o{stroke:${lightOuter}}` +
      `.iso-i{stroke:${lightInner}}` +
      `.iso-fo{fill:${lightOuter}}` +
      `.iso-fi{fill:${lightInner}}` +
      `}` +
      `</style>`;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke-linejoin="round">` +
      style +
      isoInnerPaths(role, darkOuter, darkInner, true) +
      `</svg>\n`;
    return { svg, pen: resolvedPen, role, color, fallback, darkOuter, darkInner, lightOuter, lightInner, theme };
  }

  const o = theme === "light" ? lightOuter : darkOuter;
  const i = theme === "light" ? lightInner : darkInner;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke-linejoin="round">` +
    isoInnerPaths(role, o, i, false) +
    `</svg>\n`;
  return { svg, pen: resolvedPen, role, color, fallback, darkOuter, darkInner, lightOuter, lightInner, theme };
}

export function renderFramedIsoSvg(
  pen: string,
  roleInput?: string | null,
  opts?: { size?: number; bg?: string; paddingFraction?: number }
): string {
  const { color } = resolvePenColor(pen);
  const role = normalizeIsoRole(roleInput);
  const size = opts?.size ?? 180;
  const bg = opts?.bg ?? ISO_BG_HEX;
  const padFrac = opts?.paddingFraction ?? 0.2;
  const o = tintHex(color, DIAMOND_TINT_OUTER);
  const i = tintHex(color, DIAMOND_TINT_INNER);
  const innerSize = size * (1 - 2 * padFrac);
  const scale = innerSize / 24;
  const offset = (size - innerSize) / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" stroke-linejoin="round">` +
    `<rect width="${size}" height="${size}" fill="${bg}"/>` +
    `<g transform="translate(${offset.toFixed(2)} ${offset.toFixed(2)}) scale(${scale.toFixed(4)})">` +
    isoInnerPaths(role, o, i, false) +
    `</g></svg>\n`
  );
}

export function rasterizeSvgToPng(svg: string, size: number): Buffer {
  const proc = Bun.spawnSync({
    cmd: ["rsvg-convert", "-w", String(size), "-h", String(size), "-f", "png"],
    stdin: Buffer.from(svg, "utf8"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`rsvg-convert failed (exit ${proc.exitCode}): ${proc.stderr.toString("utf8")}`);
  }
  return Buffer.from(proc.stdout);
}

/**
 * Packs PNG frames into a standard multi-resolution ICO binary container.
 * Header (6B) + directory entries (16B each) + raw PNG bytes.
 */
export function packIco(frames: Array<{ size: number; png: Buffer }>): Buffer {
  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  for (let i = 0; i < count; i++) {
    const f = frames[i];
    const base = i * 16;
    const dimByte = f.size >= 256 ? 0 : f.size;
    dirEntries.writeUInt8(dimByte, base + 0); // width
    dirEntries.writeUInt8(dimByte, base + 1); // height
    dirEntries.writeUInt8(0, base + 2); // palette count
    dirEntries.writeUInt8(0, base + 3); // reserved
    dirEntries.writeUInt16LE(1, base + 4); // color planes
    dirEntries.writeUInt16LE(32, base + 6); // bits per pixel
    dirEntries.writeUInt32LE(f.png.length, base + 8); // bytes in res
    dirEntries.writeUInt32LE(offset, base + 12); // image offset
    offset += f.png.length;
  }
  return Buffer.concat([header, dirEntries, ...frames.map((f) => f.png)]);
}

export function normalizeBasePath(raw?: string | null): string {
  const s = String(raw ?? "/").trim();
  if (!s || s === ".") return "./";
  if (s === "./") return "./";
  if (s.startsWith("./")) return s.endsWith("/") ? s : `${s}/`;
  const withLead = s.startsWith("/") ? s : `/${s}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

export interface WebManifestInput {
  name: string;
  shortName?: string;
  basePath?: string;
  version?: string;
  themeColor?: string;
  backgroundColor?: string;
}

export function buildWebManifest(input: WebManifestInput): Record<string, unknown> {
  const base = normalizeBasePath(input.basePath);
  const qs = input.version ? `?v=${encodeURIComponent(input.version)}` : "";
  const icon192 = `${base}web-app-manifest-192x192.png${qs}`;
  const icon512 = `${base}web-app-manifest-512x512.png${qs}`;
  const short = (input.shortName || input.name).slice(0, 24);
  return {
    name: input.name,
    short_name: short,
    start_url: base,
    scope: base,
    icons: [
      { src: icon192, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: icon192, sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: icon512, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: icon512, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    theme_color: input.themeColor ?? ISO_BG_HEX,
    background_color: input.backgroundColor ?? ISO_BG_HEX,
    display: "standalone",
  };
}

export interface GeneratedFaviconStack {
  pen: string;
  role: IsoRole;
  color: string;
  fallback: boolean;
  rev: string;
  etag: string;
  faviconSvg: string;
  faviconIco: Buffer;
  favicon96Png: Buffer;
  appleTouchPng: Buffer;
  manifest192Png: Buffer;
  manifest512Png: Buffer;
  manifestJson: string;
}

export function generateFaviconStack(opts: {
  pen: string;
  role?: string | null;
  name?: string;
  shortName?: string;
  basePath?: string;
}): GeneratedFaviconStack {
  const iso = renderIsoSvg(opts.pen, opts.role, { theme: "auto" });
  const darkSvg = renderIsoSvg(opts.pen, opts.role, { theme: "dark" }).svg;
  // Use dark-tuned crisp vectors for raster ICO/96px fallback (matte-dark friendly)
  // while SVG carries live prefers-color-scheme adaptation.
  const png16 = rasterizeSvgToPng(darkSvg, 16);
  const png32 = rasterizeSvgToPng(darkSvg, 32);
  const png48 = rasterizeSvgToPng(darkSvg, 48);
  const faviconIco = packIco([
    { size: 16, png: png16 },
    { size: 32, png: png32 },
    { size: 48, png: png48 },
  ]);
  const favicon96Png = rasterizeSvgToPng(darkSvg, 96);
  // Opaque matte-dark background for iOS apple-touch-icon (180x180)
  const appleTouchSvg = renderFramedIsoSvg(iso.pen, iso.role, {
    size: 180,
    bg: ISO_BG_HEX,
    paddingFraction: 0.19,
  });
  const appleTouchPng = rasterizeSvgToPng(appleTouchSvg, 180);
  // Maskable safe-zone (~22% inset padding on all sides)
  const mask192Svg = renderFramedIsoSvg(iso.pen, iso.role, {
    size: 192,
    bg: ISO_BG_HEX,
    paddingFraction: 0.22,
  });
  const mask512Svg = renderFramedIsoSvg(iso.pen, iso.role, {
    size: 512,
    bg: ISO_BG_HEX,
    paddingFraction: 0.22,
  });
  const manifest192Png = rasterizeSvgToPng(mask192Svg, 192);
  const manifest512Png = rasterizeSvgToPng(mask512Svg, 512);

  const rev = createHash("sha256")
    .update(iso.svg)
    .update(faviconIco)
    .update(appleTouchPng)
    .digest("hex")
    .slice(0, 10);

  const manifestObj = buildWebManifest({
    name: opts.name ?? iso.pen,
    shortName: opts.shortName,
    basePath: opts.basePath ?? "./",
    version: rev,
  });
  const manifestJson = JSON.stringify(manifestObj, null, 2) + "\n";

  return {
    pen: iso.pen,
    role: iso.role,
    color: iso.color,
    fallback: iso.fallback,
    rev,
    etag: `"iso-${iso.role}-${iso.pen}-${rev}"`,
    faviconSvg: iso.svg,
    faviconIco,
    favicon96Png,
    appleTouchPng,
    manifest192Png,
    manifest512Png,
    manifestJson,
  };
}

export function writeFaviconStackToDir(
  dir: string,
  opts: { pen: string; role?: string | null; name?: string; shortName?: string; basePath?: string }
): GeneratedFaviconStack {
  mkdirSync(dir, { recursive: true });
  const stack = generateFaviconStack(opts);
  writeFileSync(join(dir, "favicon.svg"), stack.faviconSvg, "utf8");
  writeFileSync(join(dir, "favicon.ico"), stack.faviconIco);
  writeFileSync(join(dir, "favicon-96x96.png"), stack.favicon96Png);
  writeFileSync(join(dir, "apple-touch-icon.png"), stack.appleTouchPng);
  writeFileSync(join(dir, "web-app-manifest-192x192.png"), stack.manifest192Png);
  writeFileSync(join(dir, "web-app-manifest-512x512.png"), stack.manifest512Png);
  writeFileSync(join(dir, "site.webmanifest"), stack.manifestJson, "utf8");
  return stack;
}

export function isRedirectStub(html: string): boolean {
  if (/http-equiv=["']?refresh["']?/i.test(html) && html.length < 4096) return true;
  if (/(?:window\.)?location(?:\.href)?\s*=\s*["']|location\.replace\(/i.test(html) && html.length < 2048) {
    return true;
  }
  return false;
}

export interface InjectFaviconOptions {
  basePath?: string; // e.g. "./" or "/theme/iso/product/dedicated/" or "/"
  version?: string;
  themeColor?: string;
  skipRedirectStubs?: boolean;
}

const EXISTING_FAVICON_TAG_RE =
  /[ \t]*<link\b[^>]*\brel=["']?(?:icon|shortcut\s+icon|apple-touch-icon|apple-touch-icon-precomposed|manifest)["']?[^>]*\/?>[ \t]*\r?\n?/gi;
const EXISTING_THEME_COLOR_RE =
  /[ \t]*<meta\b[^>]*\bname=["']?theme-color["']?[^>]*\/?>[ \t]*\r?\n?/gi;
const MARKER_COMMENT_RE = /[ \t]*<!--\s*pens-favicon-stack\s*-->[ \t]*\r?\n?/gi;

export function buildFaviconHeadTags(opts?: InjectFaviconOptions): string {
  const base = normalizeBasePath(opts?.basePath ?? "./");
  const qs = opts?.version ? `?v=${encodeURIComponent(opts.version)}` : "";
  const tc = opts?.themeColor ?? ISO_BG_HEX;
  return [
    `  <!-- pens-favicon-stack -->`,
    `  <link rel="icon" type="image/svg+xml" href="${base}favicon.svg${qs}">`,
    `  <link rel="icon" sizes="32x32" href="${base}favicon.ico${qs}">`,
    `  <link rel="apple-touch-icon" sizes="180x180" href="${base}apple-touch-icon.png${qs}">`,
    `  <link rel="manifest" href="${base}site.webmanifest${qs}">`,
    `  <meta name="theme-color" content="${tc}">`,
  ].join("\n");
}

/**
 * Idempotently injects the full favicon stack tags into an HTML document's <head>.
 * Running this twice produces byte-for-byte identical output with zero duplicates.
 */
export function injectFaviconHead(html: string, opts?: InjectFaviconOptions): { html: string; skipped: boolean; reason?: string } {
  if ((opts?.skipRedirectStubs ?? true) && isRedirectStub(html)) {
    return { html, skipped: true, reason: "redirect-stub" };
  }
  const block = buildFaviconHeadTags(opts);
  // Remove previous marker and conflicting icon/manifest/theme-color tags cleanly
  let cleaned = html
    .replace(MARKER_COMMENT_RE, "")
    .replace(EXISTING_FAVICON_TAG_RE, "")
    .replace(EXISTING_THEME_COLOR_RE, "");

  // Case 1: existing </head>
  const headCloseIdx = cleaned.search(/<\/head\s*>/i);
  if (headCloseIdx >= 0) {
    const before = cleaned.slice(0, headCloseIdx).replace(/[ \t]*\r?\n$/, "");
    const after = cleaned.slice(headCloseIdx);
    return { html: `${before}\n${block}\n${after}`, skipped: false };
  }

  // Case 2: <html ...> with missing <head>
  const htmlOpenMatch = cleaned.match(/<html\b[^>]*>/i);
  if (htmlOpenMatch && htmlOpenMatch.index !== undefined) {
    const insertAt = htmlOpenMatch.index + htmlOpenMatch[0].length;
    return {
      html: `${cleaned.slice(0, insertAt)}\n<head>\n${block}\n</head>${cleaned.slice(insertAt)}`,
      skipped: false,
    };
  }

  // Case 3: <!doctype html> without <html> or <head>
  const doctypeMatch = cleaned.match(/<!doctype\s+html[^>]*>/i);
  if (doctypeMatch && doctypeMatch.index !== undefined) {
    const insertAt = doctypeMatch.index + doctypeMatch[0].length;
    return {
      html: `${cleaned.slice(0, insertAt)}\n<head>\n${block}\n</head>${cleaned.slice(insertAt)}`,
      skipped: false,
    };
  }

  // Case 4: bare fragment
  return { html: `<head>\n${block}\n</head>\n${cleaned}`, skipped: false };
}

export function buildIsoMonolithJson() {
  return {
    theme: "04 Isometric Monolith",
    grammar: "[ pens > pen > product ] | agent",
    dna: "30 deg axonometric",
    defaultPen: "control-plane",
    defaultColor: DEFAULT_DIAMOND_COLOR,
    background: ISO_BG_HEX,
    roles: ISO_ROLE_LABELS,
    pens: PEN_DIAMONDS,
    endpoints: {
      svg: "/theme/iso/<role>/<pen>.svg",
      faviconSvg: "/theme/iso/<role>/<pen>/favicon.svg",
      faviconIco: "/theme/iso/<role>/<pen>/favicon.ico",
      favicon96: "/theme/iso/<role>/<pen>/favicon-96x96.png",
      appleTouchIcon: "/theme/iso/<role>/<pen>/apple-touch-icon.png",
      manifest192: "/theme/iso/<role>/<pen>/web-app-manifest-192x192.png",
      manifest512: "/theme/iso/<role>/<pen>/web-app-manifest-512x512.png",
      webmanifest: "/theme/iso/<role>/<pen>/site.webmanifest",
      legacyCompatible: "/theme/<diamond|product|hexagon>/<pen>.svg?style=iso",
    },
  };
}
