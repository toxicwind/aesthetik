#!/usr/bin/env bun
/**
 * publish.ts - first-class versioned approve-and-publish CLI for aesthetik -> mint.mildlyawesome.com
 *
 * Usage:
 *   bun run publish <slug> [--rev <rev>] [--dry-run] [--no-probe]
 *   bun run publish --list
 *
 * Reads /home/toxic/pens/dedicated/product/aesthetik/mint-allowlist.txt and
 * mint-published.json (versioned approval ledger), pins the target revision,
 * runs scoped mint-mirror --live --allowlist, and verifies HTTP 200 live.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "../src/config.ts";
import { runMintMirror } from "../src/mint-mirror.ts";

export interface PublishedRecord {
  slug: string;
  rev: string;
  title: string;
  url: string;
  approvedAt: string;
  history: Array<{ rev: string; approvedAt: string; title: string }>;
}

export interface PublishedLedger {
  version: 1;
  updatedAt: string;
  publicUrl: string;
  slugs: Record<string, PublishedRecord>;
}

const REPO_ROOT = resolve(import.meta.dir, "..");
const ALLOWLIST_PATH = join(REPO_ROOT, "mint-allowlist.txt");
const LEDGER_PATH = join(REPO_ROOT, "mint-published.json");

export function loadAllowlist(path = ALLOWLIST_PATH): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

export function saveAllowlist(slugs: string[], path = ALLOWLIST_PATH): void {
  const unique = Array.from(new Set(slugs)).sort();
  const body = [
    "# Explicit versioned publish allowlist for https://mint.mildlyawesome.com/",
    "# Managed by `bun run publish <slug>`. Keep unpublished drafts local on :25270.",
    ...unique,
    "",
  ].join("\n");
  writeFileSync(path, body, "utf8");
}

export function loadLedger(path = LEDGER_PATH, publicUrl = "https://mint.mildlyawesome.com"): PublishedLedger {
  if (!existsSync(path)) {
    return { version: 1, updatedAt: new Date().toISOString(), publicUrl, slugs: {} };
  }
  return JSON.parse(readFileSync(path, "utf8")) as PublishedLedger;
}

export function pinRevision(
  ledger: PublishedLedger,
  slug: string,
  rev: string,
  title: string,
  publicUrl = "https://mint.mildlyawesome.com",
): PublishedLedger {
  const now = new Date().toISOString();
  const prev = ledger.slugs[slug];
  const history = prev ? [...prev.history] : [];
  if (prev && prev.rev && prev.rev !== rev) {
    history.push({ rev: prev.rev, approvedAt: prev.approvedAt, title: prev.title });
  }
  ledger.slugs[slug] = {
    slug,
    rev,
    title,
    url: `${publicUrl.replace(/\/+$/, "")}/${slug}/`,
    approvedAt: now,
    history,
  };
  ledger.updatedAt = now;
  return ledger;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--list")) {
    const allow = loadAllowlist();
    const ledger = loadLedger();
    console.log(`[publish] allowlist (${allow.length}): ${allow.join(", ")}`);
    for (const s of allow) {
      const rec = ledger.slugs[s];
      console.log(`  - ${s} rev=${rec?.rev ?? "unpinned"} url=${rec?.url ?? `https://mint.mildlyawesome.com/${s}/`}`);
    }
    return;
  }

  const slug = argv.find((a) => !a.startsWith("-"));
  if (!slug) {
    console.error("Usage: bun run publish <slug> [--rev <rev>] [--dry-run] [--no-probe] | --list");
    process.exit(1);
  }
  const revIdx = argv.indexOf("--rev");
  const requestedRev = revIdx >= 0 ? argv[revIdx + 1] : undefined;
  const dryRun = argv.includes("--dry-run");
  const noProbe = argv.includes("--no-probe");

  const cfg = loadConfig();
  const sitesJsonPath = join(cfg.server.stateDir, "sites.json");
  if (!existsSync(sitesJsonPath)) {
    console.error(`[publish] missing sites.json at ${sitesJsonPath}`);
    process.exit(1);
  }
  const sitesRaw = JSON.parse(readFileSync(sitesJsonPath, "utf8")) as Record<string, { title?: string; currentRev?: string; rev?: string }>;
  const list = Array.isArray(sitesRaw) ? sitesRaw : Object.values(sitesRaw);
  const meta = Array.isArray(sitesRaw)
    ? (sitesRaw as Array<{ slug: string; title?: string; currentRev?: string; rev?: string }>).find((x) => x.slug === slug)
    : sitesRaw[slug];
  if (!meta) {
    console.error(`[publish] slug '${slug}' not found in local aesthetik sites.json`);
    process.exit(1);
  }
  const rev = requestedRev ?? meta.currentRev ?? meta.rev ?? "r0001";
  const title = meta.title ?? slug;

  const allow = loadAllowlist();
  if (!allow.includes(slug)) allow.push(slug);
  const ledger = pinRevision(loadLedger(), slug, rev, title);

  if (!dryRun) {
    saveAllowlist(allow);
    writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2) + "\n", "utf8");
  }

  const res = await runMintMirror({
    stateDir: cfg.server.stateDir,
    allowlist: allow,
    publicUrl: "https://mint.mildlyawesome.com",
    dryRun,
    deleteRemoved: true,
  });
  if (!res.ok) {
    console.error(`[publish] FAILED: ${res.error ?? "mirror error"}`);
    process.exit(1);
  }

  const liveUrl = `https://mint.mildlyawesome.com/${slug}/`;
  let httpStatus = 0;
  if (!dryRun && !noProbe) {
    const r = await fetch(liveUrl, { redirect: "follow" });
    httpStatus = r.status;
  }
  console.log(
    JSON.stringify(
      {
        ok: dryRun || noProbe || httpStatus === 200,
        dryRun,
        slug,
        rev,
        url: liveUrl,
        httpStatus: dryRun || noProbe ? null : httpStatus,
        totalPublished: allow.length,
      },
      null,
      2,
    ),
  );
  if (!dryRun && !noProbe && httpStatus !== 200) process.exit(1);
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[publish] fatal: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
