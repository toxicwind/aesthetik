import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAllowlist, pinRevision, saveAllowlist, type PublishedLedger } from "../bin/publish.ts";

describe("versioned approve-and-publish", () => {
  test("pins revision and preserves prior revision history", () => {
    const ledger: PublishedLedger = {
      version: 1,
      updatedAt: "2026-12-24T00:00:00.000Z",
      publicUrl: "https://mint.mildlyawesome.com",
      slugs: {},
    };
    pinRevision(ledger, "alpha", "r0001", "Alpha v1");
    expect(ledger.slugs.alpha.rev).toBe("r0001");
    expect(ledger.slugs.alpha.history.length).toBe(0);

    pinRevision(ledger, "alpha", "r0002", "Alpha v2");
    expect(ledger.slugs.alpha.rev).toBe("r0002");
    expect(ledger.slugs.alpha.history.length).toBe(1);
    expect(ledger.slugs.alpha.history[0].rev).toBe("r0001");
  });

  test("allowlist persists only explicitly approved slugs", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesthetik-pub-"));
    try {
      const p = join(dir, "mint-allowlist.txt");
      saveAllowlist(["beta", "alpha", "alpha"], p);
      const loaded = loadAllowlist(p);
      expect(loaded).toEqual(["alpha", "beta"]);
      expect(readFileSync(p, "utf8")).not.toContain("draft-secret");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
