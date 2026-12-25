/**
 * Canonical pens mainline design tokens extracted verbatim from
 * control-plane/product/pens-dashboard/src/index.css.
 *
 * Single source of truth compiled into:
 *   - css (@layer tokens, OKLCH + hex fallback)
 *   - tailwind-v4 (@theme inline block)
 *   - dtcg.json (W3C Design Tokens format)
 *   - tui.json (24-bit ANSI / opentui / pens-tui palette)
 *   - kodi.xml (eternal-ui color definitions)
 *   - pen-diamonds.json (per-pen bare diamond favicon palette)
 */
export interface MainlineTokens {
  meta: {
    name: string;
    version: string;
    source: string;
    radius: string;
    radiusCard: string;
    radiusPill: string;
    mono: string;
  };
  colors: Record<string, string>;
  charts: Record<string, string>;
}

export const PENS_MAINLINE: MainlineTokens = {
  meta: {
    name: "pens-mainline",
    version: "1.0.0",
    source: "control-plane/product/pens-dashboard/src/index.css",
    radius: "0.5rem",
    radiusCard: "10px",
    radiusPill: "7px",
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  },
  colors: {
    background: "#0b0e14",
    foreground: "#e5e7eb",
    card: "#121826",
    "card-foreground": "#e5e7eb",
    popover: "#121826",
    "popover-foreground": "#e5e7eb",
    primary: "#5ad1c4",
    "primary-foreground": "#0b0e14",
    secondary: "#151c28",
    "secondary-foreground": "#c9d1d9",
    muted: "#141a24",
    "muted-foreground": "#808998",
    "aesthetik-muted": "#4d5566",
    accent: "#182232",
    "accent-foreground": "#e6edf3",
    destructive: "#f87171",
    border: "#1f2937",
    input: "#1f2937",
    ring: "#5ad1c4",
    sidebar: "#0f1522",
    "sidebar-foreground": "#e5e7eb",
    "sidebar-primary": "#5ad1c4",
    "sidebar-primary-foreground": "#0b0e14",
    "sidebar-accent": "#151d2b",
    "sidebar-accent-foreground": "#e6edf3",
    "sidebar-border": "#1f2937",
    "sidebar-ring": "#5ad1c4",
    success: "#3fb950",
    warning: "#e8a13a",
    info: "#5ad1c4",
  },
  charts: {
    "chart-1": "#5ad1c4",
    "chart-2": "#3fb950",
    "chart-3": "#d29922",
    "chart-4": "#a371f7",
    "chart-5": "#f85149",
  },
};

export const DEFAULT_DIAMOND_COLOR = "#5ad1c4";

/**
 * Approved per-pen bare diamond favicon palette (zero box/background,
 * high-contrast against matte-dark #0b0e14).
 */
export const PEN_DIAMONDS: Record<string, string> = {
  "control-plane": "#5ad1c4",
  strawberrychips: "#ff5fa2",
  flux: "#f5a623",
  geode: "#a78bfa",
  dedicated: "#c084fc",
  kelpie: "#38bdf8",
  hermes: "#fbbf24",
  olympus: "#e2e8f0",
  forge: "#fb7185",
  mosaic: "#818cf8",
  barn: "#a3e635",
  fathom: "#2dd4bf",
  llama: "#fb923c",
  army: "#4ade80",
  netrace: "#22d3ee",
  "agentic-moment": "#f472b6",
  rig: "#94a3b8",
};

export type PenDiamondVariant = "double-lighter" | "agent-hexagon" | "product-cube";

export const DEFAULT_DIAMOND_VARIANT: PenDiamondVariant = "double-lighter";

export const DIAMOND_TINT_OUTER = 0.16;
export const DIAMOND_TINT_INNER = 0.42;

export const DIAMOND_VARIANTS = {
  "double-lighter": {
    number: 3,
    label: "Double-Diamond (2 Lighter Shades)",
    viewBox: "0 0 24 24",
    outerPath: "M12 2L2 12l10 10 10-10L12 2z",
    outerStrokeWidth: 2,
    outerTint: DIAMOND_TINT_OUTER,
    innerPath: "M12 7l-5 5 5 5 5-5-5-5z",
    innerStrokeWidth: 1,
    innerOpacity: 0.45,
    innerTint: DIAMOND_TINT_INNER,
  },
  "agent-hexagon": {
    number: 4,
    label: "Agent Hexagon",
    viewBox: "0 0 24 24",
    outerPath: "M12 2L20.66 7v10L12 22 3.34 17V7L12 2z",
    outerStrokeWidth: 2,
    outerStrokeLinejoin: "round",
    innerPath: "M12 6.5l5.2 3v6L12 18.5l-5.2-3v-6L12 6.5z",
    innerOpacity: 0.28,
  },
  "product-cube": {
    number: 3,
    label: "Isometric Cube",
    viewBox: "0 0 24 24",
    outerPath: "M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5L12 2.5z",
    outerStrokeWidth: 2,
    outerStrokeLinejoin: "round",
    outerTint: DIAMOND_TINT_OUTER,
    topFacePath: "M12 2.5l8.2 4.75L12 12 3.8 7.25 12 2.5z",
    topFaceOpacity: 0.45,
    innerEdgePath: "M3.8 7.25L12 12l8.2-4.75M12 12v9.5",
    innerStrokeWidth: 1.4,
    innerTint: DIAMOND_TINT_INNER,
  },
} as const;

export function tintHex(hex: string, amount: number): string {
  const h = hex.replace("#", "");
  return (
    "#" +
    [0, 2, 4]
      .map((i) => {
        const c = parseInt(h.slice(i, i + 2), 16);
        return Math.floor(c + (255 - c) * amount)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

export function normalizeDiamondVariant(raw?: string | null): PenDiamondVariant {
  if (raw === "agent-hexagon" || raw === "hexagon" || raw === "4") return "agent-hexagon";
  if (raw === "product-cube" || raw === "isometric-cube" || raw === "cube" || raw === "product") return "product-cube";
  return DEFAULT_DIAMOND_VARIANT;
}

export function renderPenProductSvg(pen: string) {
  return renderPenDiamondSvg(pen, "product-cube");
}

export function renderPenDiamondSvg(
  pen: string,
  variantInput?: string | null
): { svg: string; color: string; fallback: boolean; variant: PenDiamondVariant; outerColor: string; innerColor: string } {
  const known = Object.prototype.hasOwnProperty.call(PEN_DIAMONDS, pen);
  const color = known ? PEN_DIAMONDS[pen] : DEFAULT_DIAMOND_COLOR;
  const variant = normalizeDiamondVariant(variantInput);
  if (variant === "agent-hexagon") {
    const v = DIAMOND_VARIANTS["agent-hexagon"];
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${v.viewBox}" fill="none" stroke="${color}" stroke-width="${v.outerStrokeWidth}" stroke-linejoin="${v.outerStrokeLinejoin}">` +
      `<path d="${v.outerPath}"/>` +
      `<path d="${v.innerPath}" fill="${color}" opacity="${v.innerOpacity}" stroke="none"/>` +
      `</svg>\n`;
    return { svg, color, fallback: !known, variant, outerColor: color, innerColor: color };
  }
  if (variant === "product-cube") {
    const v = DIAMOND_VARIANTS["product-cube"];
    const outerColor = tintHex(color, v.outerTint);
    const innerColor = tintHex(color, v.innerTint);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${v.viewBox}" fill="none" stroke-linejoin="${v.outerStrokeLinejoin}">` +
      `<path d="${v.outerPath}" stroke="${outerColor}" stroke-width="${v.outerStrokeWidth}"/>` +
      `<path d="${v.topFacePath}" fill="${innerColor}" opacity="${v.topFaceOpacity}"/>` +
      `<path d="${v.innerEdgePath}" stroke="${innerColor}" stroke-width="${v.innerStrokeWidth}" stroke-linecap="round"/>` +
      `</svg>\n`;
    return { svg, color, fallback: !known, variant, outerColor, innerColor };
  }
  const v = DIAMOND_VARIANTS["double-lighter"];
  const outerColor = tintHex(color, v.outerTint);
  const innerColor = tintHex(color, v.innerTint);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${v.viewBox}" fill="none" stroke="${outerColor}" stroke-width="${v.outerStrokeWidth}">` +
    `<path d="${v.outerPath}"/>` +
    `<path d="${v.innerPath}" fill="${innerColor}" opacity="${v.innerOpacity}" stroke="${innerColor}" stroke-width="${v.innerStrokeWidth}"/>` +
    `</svg>\n`;
  return { svg, color, fallback: !known, variant, outerColor, innerColor };
}

function srgbChannel(hex2: string): number {
  const c = parseInt(hex2, 16) / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const h = hex.replace("#", "");
  const r = srgbChannel(h.slice(0, 2));
  const g = srgbChannel(h.slice(2, 4));
  const b = srgbChannel(h.slice(4, 6));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return +((hi + 0.05) / (lo + 0.05)).toFixed(2);
}

export interface ContrastCheck {
  pair: string;
  fg: string;
  bg: string;
  ratio: number;
  aa: boolean;
  aaa: boolean;
}

export function auditContrast(t: MainlineTokens = PENS_MAINLINE): ContrastCheck[] {
  const pairs: Array<[string, string, string]> = [
    ["foreground/background", t.colors.foreground, t.colors.background],
    ["foreground/card", t.colors.foreground, t.colors.card],
    ["primary/background", t.colors.primary, t.colors.background],
    ["primary-fg/primary", t.colors["primary-foreground"], t.colors.primary],
    ["warning/background", t.colors.warning, t.colors.background],
    ["destructive/background", t.colors.destructive, t.colors.background],
    ["success/background", t.colors.success, t.colors.background],
    ["muted-fg/background", t.colors["muted-foreground"], t.colors.background],
    ["sidebar-fg/sidebar", t.colors["sidebar-foreground"], t.colors.sidebar],
  ];
  return pairs.map(([pair, fg, bg]) => {
    const ratio = contrastRatio(fg, bg);
    return { pair, fg, bg, ratio, aa: ratio >= 4.5, aaa: ratio >= 7.0 };
  });
}
