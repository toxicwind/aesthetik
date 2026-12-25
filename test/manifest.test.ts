import { describe, expect, test } from "bun:test";
import { extractPensManifest, validatePensManifest } from "../src/manifest.ts";

describe("pens-manifest helper", () => {
  const valid = {
    version: "1",
    slug: "sample",
    title: "Sample",
    sourceDocs: ["docs/sample.md"],
    endpoints: [{ id: "health", method: "GET", url: "/api/pens-health" }],
    actions: [{ id: "refresh", label: "Refresh", endpointId: "health" }],
    snapshotMode: "static-first",
  };

  test("returns hasManifest:false when absent", () => {
    expect(extractPensManifest("<html><body>plain</body></html>")).toEqual({ hasManifest: false });
  });

  test("extracts and validates a well-formed manifest", () => {
    const html = `<html><body><script type="application/json" id="pens-manifest">${JSON.stringify(valid)}</script></body></html>`;
    const res = extractPensManifest(html);
    expect(res.hasManifest).toBe(true);
    if (res.hasManifest && res.ok) {
      expect(res.manifest.slug).toBe("sample");
      expect(res.manifest.snapshotMode).toBe("static-first");
    }
  });

  test("rejects malformed JSON and invalid schema", () => {
    const badJson = `<html><script id="pens-manifest" type="application/json">{oops}</script></html>`;
    const r1 = extractPensManifest(badJson);
    expect(r1.hasManifest).toBe(true);
    expect("ok" in r1 && r1.ok).toBe(false);

    const r2 = validatePensManifest({ ...valid, version: "2" });
    expect(r2.ok).toBe(false);
  });
});
