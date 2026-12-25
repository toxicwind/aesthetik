import { describe, expect, test } from "bun:test";
import {
  ISO_BG_HEX,
  buildWebManifest,
  generateFaviconStack,
  injectFaviconHead,
  renderIsoSvg,
} from "../theme/favicon-stack.ts";
import { DEFAULT_DIAMOND_COLOR, PEN_DIAMONDS } from "../theme/tokens.schema.ts";

function pngDims(buf: Buffer): { width: number; height: number } {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, then IHDR chunk length/type/width/height
  expect(buf.slice(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(buf.slice(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe("04 Isometric Monolith production favicon stack", () => {
  test("renders all 4 roles and falls back cleanly on unknown pen", () => {
    for (const role of ["pens", "pen", "product", "agent"] as const) {
      const r = renderIsoSvg("strawberrychips", role);
      expect(r.fallback).toBe(false);
      expect(r.role).toBe(role);
      expect(r.color).toBe(PEN_DIAMONDS.strawberrychips);
      expect(r.svg).toContain('viewBox="0 0 24 24"');
      expect(r.svg).toContain("@media (prefers-color-scheme:light)");
      expect(r.svg).toContain(r.darkOuter);
      expect(r.svg).toContain(r.lightOuter);
      expect(r.lightOuter).not.toBe(r.darkOuter);
    }

    const unk = renderIsoSvg("nonexistent-pen-xyz", "product");
    expect(unk.fallback).toBe(true);
    expect(unk.color).toBe(DEFAULT_DIAMOND_COLOR);
  });

  test("generates valid multi-size ICO (16/32/48), PNG dimensions, and subpath-safe manifest", () => {
    const stack = generateFaviconStack({
      pen: "control-plane",
      role: "pens",
      name: "pens-root",
      basePath: "/s/demo-slug/",
    });

    // ICO header validation
    const ico = stack.faviconIco;
    expect(ico.readUInt16LE(0)).toBe(0); // reserved
    expect(ico.readUInt16LE(2)).toBe(1); // type ICO
    expect(ico.readUInt16LE(4)).toBe(3); // 3 sizes: 16, 32, 48
    const sizes = [0, 1, 2].map((i) => ico.readUInt8(6 + i * 16));
    expect(sizes).toEqual([16, 32, 48]);

    // Embedded PNG payload dimensions inside ICO
    for (let i = 0; i < 3; i++) {
      const entryOff = 6 + i * 16;
      const len = ico.readUInt32LE(entryOff + 8);
      const off = ico.readUInt32LE(entryOff + 12);
      const dims = pngDims(ico.slice(off, off + len));
      expect(dims.width).toBe(sizes[i]);
      expect(dims.height).toBe(sizes[i]);
    }

    // Standalone PNG dimensions
    expect(pngDims(stack.favicon96Png)).toEqual({ width: 96, height: 96 });
    expect(pngDims(stack.appleTouchPng)).toEqual({ width: 180, height: 180 });
    expect(pngDims(stack.manifest192Png)).toEqual({ width: 192, height: 192 });
    expect(pngDims(stack.manifest512Png)).toEqual({ width: 512, height: 512 });

    // Manifest validity & subpath rewriting
    const m = JSON.parse(stack.manifestJson) as {
      start_url: string;
      scope: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ src: string; sizes: string; purpose: string }>;
    };
    expect(m.start_url).toBe("/s/demo-slug/");
    expect(m.scope).toBe("/s/demo-slug/");
    expect(m.theme_color).toBe(ISO_BG_HEX);
    expect(m.background_color).toBe(ISO_BG_HEX);
    expect(m.icons.length).toBe(4);
    for (const ic of m.icons) {
      expect(ic.src.startsWith("/s/demo-slug/web-app-manifest-")).toBe(true);
    }
    expect(m.icons.some((ic) => ic.purpose === "maskable" && ic.sizes === "192x192")).toBe(true);
    expect(m.icons.some((ic) => ic.purpose === "maskable" && ic.sizes === "512x512")).toBe(true);

    const rel = buildWebManifest({ name: "rel-test", basePath: "./" }) as { start_url: string; icons: Array<{ src: string }> };
    expect(rel.start_url).toBe("./");
    expect(rel.icons[0].src).toBe("./web-app-manifest-192x192.png");
  });

  test("injectFaviconHead is idempotent, handles missing <head>, replaces conflicts, and skips redirect stubs", () => {
    const baseDoc = `<!doctype html><html><head><title>Test</title><link rel="icon" href="/old.ico"><link rel="shortcut icon" href="/old2.ico"><meta name="theme-color" content="#fff"></head><body>Hi</body></html>`;
    const once = injectFaviconHead(baseDoc, { basePath: "./", version: "abc123" });
    const twice = injectFaviconHead(once.html, { basePath: "./", version: "abc123" });
    expect(once.skipped).toBe(false);
    expect(twice.html).toBe(once.html);
    expect((once.html.match(/rel="icon" type="image\/svg\+xml"/g) || []).length).toBe(1);
    expect((once.html.match(/rel="apple-touch-icon"/g) || []).length).toBe(1);
    expect((once.html.match(/rel="manifest"/g) || []).length).toBe(1);
    expect((once.html.match(/name="theme-color"/g) || []).length).toBe(1);
    expect(once.html).not.toContain("/old.ico");

    const noHead = `<!doctype html><html><body>No head here</body></html>`;
    const fixed = injectFaviconHead(noHead, { basePath: "/sub/" });
    expect(fixed.skipped).toBe(false);
    expect(fixed.html).toContain("<head>");
    expect(fixed.html).toContain("/sub/site.webmanifest");
    expect(injectFaviconHead(fixed.html, { basePath: "/sub/" }).html).toBe(fixed.html);

    const stub = `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=/live/"></head><body>Redirecting</body></html>`;
    const skipped = injectFaviconHead(stub, { basePath: "./" });
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe("redirect-stub");
    expect(skipped.html).toBe(stub);
  });
});
