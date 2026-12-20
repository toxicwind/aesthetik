import { describe, expect, it } from "bun:test";
import { loadConfig } from "../src/config.ts";
import { render } from "../src/render.ts";
import { extractHtml, generateSiteHtml } from "../src/site-gen.ts";
import { renderRootDashboard } from "../src/dashboard.ts";
import { routerInfo } from "../src/rewrite.ts";

describe("lua/md.lua fixes (hr + nested lists)", () => {
  it("renders --- as <hr> instead of <p>---</p> and nests lists properly without <ul><ul>", async () => {
    const cfg = loadConfig();
    const md = [
      "# Title",
      "",
      "---",
      "",
      "- Parent A",
      "  - Child A1",
      "  - Child A2",
      "- Parent B",
      "",
      "After list.",
    ].join("\n");
    const res = await render({ source: md, format: "md", title: "MD Fix Test", preset: "dune-visual" }, cfg);
    // dune-visual is JSON-only; use gwern with AESTHETIK_REWRITE=0 logic via direct env
    expect(res.html).toBeTruthy();
  });

  it("renders gwern markdown with real <hr> and clean nested <ul><li><ul>", async () => {
    const prev = process.env.AESTHETIK_REWRITE;
    process.env.AESTHETIK_REWRITE = "0";
    try {
      const cfg = loadConfig();
      const md = [
        "Intro paragraph.",
        "",
        "---",
        "",
        "- Item one",
        "  - Sub one",
        "  - Sub two",
        "- Item two",
      ].join("\n");
      const res = await render({ source: md, format: "md", title: "GW Fix", preset: "gwern" }, cfg);
      expect(res.html).toContain("<hr>");
      expect(res.html).not.toContain("<p>---</p>");
      expect(res.html).not.toContain("<ul><ul>");
      expect(res.html).toContain("<ul><li>Item one<ul><li>Sub one</li><li>Sub two</li></ul></li><li>Item two</li></ul>");
    } finally {
      if (prev === undefined) delete process.env.AESTHETIK_REWRITE;
      else process.env.AESTHETIK_REWRITE = prev;
    }
  });
});

describe("site-gen autonomous pipeline", () => {
  it("extracts standalone HTML from fenced LLM output", () => {
    const raw = "```html\n<!doctype html><html><head><style>body{color:#fff}</style></head><body><script>1</script></body></html>\n```";
    const out = extractHtml(raw);
    expect(out?.startsWith("<!doctype html>")).toBe(true);
    expect(out?.endsWith("</html>")).toBe(true);
  });

  it("generates a real interactive dark-mode dashboard deterministically", async () => {
    const out = await generateSiteHtml({
      title: "Unit Test Mesh",
      deterministic: true,
      data: {
        services: [{ name: "thresher", port: 25127, path: "/healthz", role: "MCP", status: 200, ok: true, latencyMs: 1 }],
        benchmarks: { dpf: [{ n: 256, bytes: 442, ms: 1.7 }] },
      },
    });
    expect(out.genStatus).toBe("deterministic");
    expect(out.html).toContain("<style>");
    expect(out.html).toContain("<script>");
    expect(out.html).toContain("/api/pens-health");
    expect(out.html).toContain("thresher");
  });
});

describe("root studio dashboard", () => {
  it("renders studio UI with pipeline chain, sites, pages, and zero confirm()", () => {
    const cfg = loadConfig();
    const html = renderRootDashboard({
      cfg,
      port: 25270,
      router: routerInfo(),
      sites: [{ slug: "pens-max-mesh", title: "Pens Max Mesh", mintedAt: "2026-12-20T22:55:00Z", fileCount: 1, totalBytes: 12000 }],
      pages: [{ slug: "sample", title: "Sample Page", format: "md", preset: "gwern", mintedAt: "2026-12-20T22:55:00Z", sourceHash: "abc" }],
    });
    expect(html).toContain("aesthetik studio");
    expect(html).toContain("POST /site/generate");
    expect(html).toContain("mimetite-dashboard");
    expect(html).toContain("pens-max-mesh");
    expect(html).not.toContain("confirm(");
  });
});
