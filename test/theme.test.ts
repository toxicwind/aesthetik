import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileTheme } from "../theme/pipeline.ts";
import { DEFAULT_DIAMOND_COLOR, PEN_DIAMONDS, renderPenDiamondSvg, renderPenProductSvg } from "../theme/tokens.schema.ts";

const THEME = join(import.meta.dir, "..", "theme");
const DIST = join(THEME, "dist");

describe("aesthetik unified theme/CSS/JS layer", () => {
  test("tokens.css exports matte-dark palette tokens", () => {
    const p = join(THEME, "tokens.css");
    expect(existsSync(p)).toBe(true);
    const css = readFileSync(p, "utf8");
    expect(css).toContain("--ak-bg: #0b0e14");
    expect(css).toContain("--ak-teal: #5ad1c4");
    expect(css).toContain("--ak-radius-card: 10px");
  });

  test("scroll.css includes sticky stage, native scroll timeline, and reduced-motion guard", () => {
    const p = join(THEME, "scroll.css");
    expect(existsSync(p)).toBe(true);
    const css = readFileSync(p, "utf8");
    expect(css).toContain(".ak-sticky-stage");
    expect(css).toContain("animation-timeline: scroll(");
    expect(css).toContain("prefers-reduced-motion: reduce");
  });

  test("scroll.js exports initReveals, bindStickyCanvas, and subscribeThemeUpdates", () => {
    const p = join(THEME, "scroll.js");
    expect(existsSync(p)).toBe(true);
    const js = readFileSync(p, "utf8");
    expect(js).toContain("export function initReveals");
    expect(js).toContain("export function bindStickyCanvas");
    expect(js).toContain("export function subscribeThemeUpdates");
  });

  test("compileTheme builds all 6 targets + manifest.json with 9/9 WCAG AA pass", () => {
    const manifest = compileTheme();
    expect(manifest.rev).toMatch(/^[0-9a-f]{12}$/);
    expect(manifest.contrast.total).toBe(9);
    expect(manifest.contrast.aaPass).toBe(9);
    expect(manifest.contrast.aaFail).toEqual([]);
    for (const f of ["tokens.css", "tailwind.css", "dtcg.json", "tui.json", "kodi.xml", "pen-diamonds.json", "manifest.json"]) {
      expect(existsSync(join(DIST, f))).toBe(true);
    }
    expect(manifest.targets).toContain("/theme/pen-diamonds.json");
    const diskManifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
    expect(diskManifest.rev).toBe(manifest.rev);
  });

  test("pen-diamonds palette and bare diamond SVG helper match approved map", () => {
    expect(Object.keys(PEN_DIAMONDS).length).toBe(17);
    expect(PEN_DIAMONDS["control-plane"]).toBe("#5ad1c4");
    expect(PEN_DIAMONDS.strawberrychips).toBe("#ff5fa2");
    expect(PEN_DIAMONDS["agentic-moment"]).toBe("#f472b6");
    expect(PEN_DIAMONDS.rig).toBe("#94a3b8");

    const disk = JSON.parse(readFileSync(join(DIST, "pen-diamonds.json"), "utf8"));
    expect(disk.default).toBe(DEFAULT_DIAMOND_COLOR);
    expect(disk.pens).toEqual(PEN_DIAMONDS);

    expect(disk.defaultVariant).toBe("double-lighter");
    expect(Object.keys(disk.variants)).toEqual(["double-lighter", "agent-hexagon", "product-cube"]);
    expect(disk.shades["control-plane"]).toEqual({
      base: "#5ad1c4",
      outer: "#74d8cd",
      inner: "#9fe4dc",
    });

    const known = renderPenDiamondSvg("strawberrychips");
    expect(known.fallback).toBe(false);
    expect(known.variant).toBe("double-lighter");
    expect(known.color).toBe("#ff5fa2");
    expect(known.outerColor).toBe("#ff78b0");
    expect(known.innerColor).toBe("#ffa2c9");
    expect(known.svg).toContain('viewBox="0 0 24 24"');
    expect(known.svg).toContain('stroke="#ff78b0"');
    expect(known.svg).toContain('fill="#ffa2c9" opacity="0.45"');
    expect(known.svg).not.toContain("<rect");

    const hex = renderPenDiamondSvg("agentic-moment", "agent-hexagon");
    expect(hex.fallback).toBe(false);
    expect(hex.variant).toBe("agent-hexagon");
    expect(hex.color).toBe("#f472b6");
    expect(hex.svg).toContain('viewBox="0 0 24 24"');
    expect(hex.svg).toContain('stroke-linejoin="round"');
    expect(hex.svg).toContain('fill="#f472b6" opacity="0.28"');

    const cube = renderPenProductSvg("strawberrychips");
    expect(cube.fallback).toBe(false);
    expect(cube.variant).toBe("product-cube");
    expect(cube.color).toBe("#ff5fa2");
    expect(cube.outerColor).toBe("#ff78b0");
    expect(cube.innerColor).toBe("#ffa2c9");
    expect(cube.svg).toContain('viewBox="0 0 24 24"');
    expect(cube.svg).toContain('d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5L12 2.5z"');
    expect(cube.svg).toContain('stroke="#ffa2c9" stroke-width="1.4"');

    const unknown = renderPenDiamondSvg("unlisted-pen");
    expect(unknown.fallback).toBe(true);
    expect(unknown.variant).toBe("double-lighter");
    expect(unknown.color).toBe("#5ad1c4");
    expect(unknown.svg).toContain('stroke="#74d8cd"');
  });
});
