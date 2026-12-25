import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildMirrorStage,
  computeManifestDiff,
  loadAllowlistFile,
  renderMintIndexHtml,
} from "../src/mint-mirror.ts";

function makeFixtureState(): string {
  const dir = mkdtempSync(join(tmpdir(), "aesthetik-mint-test-"));
  mkdirSync(join(dir, "sites", "alpha"), { recursive: true });
  mkdirSync(join(dir, "sites", "beta", "assets"), { recursive: true });
  writeFileSync(join(dir, "sites", "alpha", "index.html"), "<h1>Alpha</h1>", "utf8");
  writeFileSync(join(dir, "sites", "beta", "index.html"), "<h1>Beta</h1>", "utf8");
  writeFileSync(join(dir, "sites", "beta", "assets", "app.js"), "console.log('ok');", "utf8");
  writeFileSync(
    join(dir, "sites.json"),
    JSON.stringify([
      { slug: "alpha", title: "Alpha Page \u2014 test", mintedAt: "2026-12-23T01:00:00.000Z", fileCount: 1, totalBytes: 14 },
      { slug: "beta", title: "Beta Site \u2013 v2", mintedAt: "2026-12-23T02:00:00.000Z", fileCount: 2, totalBytes: 31 },
    ]),
    "utf8",
  );
  return dir;
}

describe("mint-mirror", () => {
  test("stages all /s/ sites with deterministic hashes and zero em/en-dashes", () => {
    const stateDir = makeFixtureState();
    try {
      const res = buildMirrorStage({ stateDir, publicUrl: "https://mint.mildlyawesome.com" });
      expect(res.manifest.totalSites).toBe(2);
      expect(res.manifest.totalFiles).toBe(3);
      expect(res.diff.added).toEqual(["alpha", "beta"]);
      expect(res.diff.removed).toEqual([]);

      const html = readFileSync(join(res.stageDir, "index.html"), "utf8");
      expect(html).toContain("/s/alpha/");
      expect(html).toContain("/s/beta/");
      expect(html).not.toMatch(/[\u2013\u2014]/);

      const stagedJs = readFileSync(join(res.stageDir, "s", "beta", "assets", "app.js"), "utf8");
      expect(stagedJs).toBe("console.log('ok');");
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("respects allowlist and exclude filters", () => {
    const stateDir = makeFixtureState();
    try {
      const onlyAlpha = buildMirrorStage({ stateDir, allowlist: ["alpha"] });
      expect(onlyAlpha.manifest.sites.map((s) => s.slug)).toEqual(["alpha"]);

      const noAlpha = buildMirrorStage({ stateDir, exclude: ["alpha"] });
      expect(noAlpha.manifest.sites.map((s) => s.slug)).toEqual(["beta"]);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("detects added, updated, unchanged, and removed diffs", () => {
    const stateDir = makeFixtureState();
    try {
      const first = buildMirrorStage({ stateDir });
      writeFileSync(join(stateDir, "sites", "alpha", "index.html"), "<h1>Alpha v2</h1>", "utf8");
      rmSync(join(stateDir, "sites", "beta"), { recursive: true, force: true });
      mkdirSync(join(stateDir, "sites", "gamma"), { recursive: true });
      writeFileSync(join(stateDir, "sites", "gamma", "index.html"), "<h1>Gamma</h1>", "utf8");

      const second = buildMirrorStage({ stateDir });
      const diff = computeManifestDiff(first.manifest, second.manifest);
      expect(diff.added).toEqual(["gamma"]);
      expect(diff.updated).toEqual(["alpha"]);
      expect(diff.removed).toEqual(["beta"]);
      expect(diff.unchanged).toEqual([]);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test("loads text and JSON allowlists", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesthetik-allow-"));
    try {
      const txtPath = join(dir, "allow.txt");
      writeFileSync(txtPath, "# comment\nalpha\n\nbeta # inline\n", "utf8");
      expect(loadAllowlistFile(txtPath)).toEqual(["alpha", "beta"]);

      const jsonPath = join(dir, "allow.json");
      writeFileSync(jsonPath, JSON.stringify({ slugs: ["alpha", "gamma"] }), "utf8");
      expect(loadAllowlistFile(jsonPath)).toEqual(["alpha", "gamma"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renderMintIndexHtml handles empty manifest cleanly", () => {
    const html = renderMintIndexHtml({
      version: 1,
      generatedAt: "2026-12-23T00:00:00.000Z",
      publicUrl: "https://mint.mildlyawesome.com",
      sourceStateDir: "/tmp/none",
      totalSites: 0,
      totalFiles: 0,
      totalBytes: 0,
      sites: [],
    });
    expect(html).toContain("No mirrored sites yet.");
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });
});
