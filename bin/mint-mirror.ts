#!/usr/bin/env bun
/**
 * mint-mirror.ts - reusable continuous mirror CLI for aesthetik /s/<slug>/ sites
 * to mint.mildlyawesome.com (default: dry-run; pass --live to rsync to origin).
 *
 * Commands:
 *   plan    Build local staging tree + manifest diff (alias for mirror --dry-run)
 *   mirror  Sync /s/<slug>/ sites (all or allowlist/exclude) to remote origin
 *   watch   Continuously watch stateDir/sites and re-mirror on changes
 *   status  Inspect local mirror manifest state + live DNS/HTTP probe on mint host
 *
 * Flags:
 *   --dry-run                Stage + diff locally only (default)
 *   --live                   Rsync staged tree to remote host and update manifest
 *   --slug <s1,s2>           Include only listed slugs
 *   --exclude <s1,s2>        Exclude listed slugs
 *   --allowlist <path>       Load included slugs from .json or newline text file
 *   --no-delete              Do not pass --delete to rsync
 *   --interval <seconds>     Poll fallback interval for watch mode (default: 30)
 *   --debounce <ms>          Debounce window for fs.watch events (default: 1500)
 *   --remote-host <user@ip>  Override remote host (default: root@172.96.160.178)
 *   --remote-dir <path>      Override remote dir (default: /opt/dedi-ops/www/mint)
 *   --public-url <url>       Override public URL (default: https://mint.mildlyawesome.com)
 *   --json                   Emit machine-readable JSON summary
 */
import { watch as fsWatch, existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import {
  defaultMirrorOptions,
  loadAllowlistFile,
  loadPreviousManifest,
  probeMintHost,
  runMintMirror,
} from "../src/mint-mirror.ts";

function parseList(val: string | undefined): string[] {
  if (!val) return [];
  return val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0) return undefined;
  return args[idx + 1];
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function printSummary(res: Awaited<ReturnType<typeof runMintMirror>>, asJson: boolean) {
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: res.ok,
          dryRun: res.dryRun,
          publicUrl: res.publicUrl,
          remoteTarget: res.remoteTarget,
          stageDir: res.stageDir,
          totals: {
            sites: res.manifest.totalSites,
            files: res.manifest.totalFiles,
            bytes: res.manifest.totalBytes,
          },
          diff: res.diff,
          skippedInvalidSlugs: res.skippedInvalidSlugs,
          rsyncExitCode: res.rsyncExitCode,
          error: res.error,
        },
        null,
        2,
      ),
    );
    return;
  }

  const mode = res.dryRun ? "DRY-RUN" : "LIVE";
  console.log(`[mint-mirror] ${mode} ${res.ok ? "OK" : "FAILED"} -> ${res.remoteTarget}`);
  console.log(
    `[mint-mirror] Staged ${res.manifest.totalSites} sites, ${res.manifest.totalFiles} files (${formatBytes(res.manifest.totalBytes)}) at ${res.stageDir}`,
  );
  console.log(
    `[mint-mirror] Diff: +${res.diff.added.length} added (${formatBytes(res.diff.addedBytes)}), ~${res.diff.updated.length} updated (${formatBytes(res.diff.updatedBytes)}), -${res.diff.removed.length} removed (${formatBytes(res.diff.removedBytes)}), =${res.diff.unchanged.length} unchanged`,
  );
  if (res.diff.added.length > 0) console.log(`  added: ${res.diff.added.join(", ")}`);
  if (res.diff.updated.length > 0) console.log(`  updated: ${res.diff.updated.join(", ")}`);
  if (res.diff.removed.length > 0) console.log(`  removed: ${res.diff.removed.join(", ")}`);
  if (res.skippedInvalidSlugs.length > 0) console.log(`  skipped invalid slugs: ${res.skippedInvalidSlugs.join(", ")}`);
  if (!res.dryRun && res.rsyncOutput) {
    console.log(`[mint-mirror] rsync:\n${res.rsyncOutput}`);
  }
  if (res.error) console.error(`[mint-mirror] error: ${res.error}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "mirror";
  const cfg = loadConfig();
  const defaults = defaultMirrorOptions(cfg.server.stateDir);
  const asJson = hasFlag(argv, "--json");

  const live = hasFlag(argv, "--live");
  const dryRun = cmd === "plan" ? true : !live || hasFlag(argv, "--dry-run");
  const deleteRemoved = !hasFlag(argv, "--no-delete");
  const publicUrl = getFlag(argv, "--public-url") ?? defaults.publicUrl;
  const remoteHost = getFlag(argv, "--remote-host") ?? defaults.remoteHost;
  const remoteDir = getFlag(argv, "--remote-dir") ?? defaults.remoteDir;

  const allowlistPath = getFlag(argv, "--allowlist") ?? process.env.MINT_ALLOWLIST_FILE;
  const allowFromFile = allowlistPath ? loadAllowlistFile(allowlistPath) : [];
  const allowFromFlag = parseList(getFlag(argv, "--slug"));
  const allowlist = allowFromFlag.length > 0 ? allowFromFlag : allowFromFile;
  const exclude = parseList(getFlag(argv, "--exclude"));

  if (cmd === "status") {
    const prev = loadPreviousManifest(defaults.manifestStatePath);
    const probe = await probeMintHost(publicUrl);
    if (asJson) {
      console.log(JSON.stringify({ localManifest: prev ? { generatedAt: prev.generatedAt, totalSites: prev.totalSites, totalFiles: prev.totalFiles, totalBytes: prev.totalBytes } : null, probe }, null, 2));
      return;
    }
    if (prev) {
      console.log(`[mint-mirror] Last synced: ${prev.generatedAt} (${prev.totalSites} sites, ${prev.totalFiles} files, ${formatBytes(prev.totalBytes)})`);
    } else {
      console.log(`[mint-mirror] No live sync manifest yet at ${defaults.manifestStatePath}`);
    }
    console.log(`[mint-mirror] Host probe ${probe.publicUrl}: dnsResolved=${probe.dnsResolved} httpStatus=${probe.httpStatus ?? "none"}${probe.error ? ` error=${probe.error}` : ""}`);
    if (!probe.dnsResolved) {
      console.log(`[mint-mirror] Missing edge config: add DNS CNAME for ${probe.hostname}, cloudflared ingress entry, and Traefik nginx container (see docs/MINT-MIRROR-SETUP.md).`);
    }
    return;
  }

  if (cmd === "mirror" || cmd === "plan") {
    const res = await runMintMirror({
      stateDir: cfg.server.stateDir,
      allowlist: allowlist.length > 0 ? allowlist : undefined,
      exclude: exclude.length > 0 ? exclude : undefined,
      publicUrl,
      remoteHost,
      remoteDir,
      dryRun,
      deleteRemoved,
    });
    printSummary(res, asJson);
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "watch") {
    const intervalSec = Math.max(5, Number(getFlag(argv, "--interval") ?? "30") || 30);
    const debounceMs = Math.max(250, Number(getFlag(argv, "--debounce") ?? "1500") || 1500);
    const sitesDir = join(cfg.server.stateDir, "sites");
    const sitesJson = join(cfg.server.stateDir, "sites.json");

    let running = false;
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopping = false;

    const trigger = async (reason: string) => {
      if (stopping) return;
      if (running) {
        dirty = true;
        return;
      }
      running = true;
      try {
        console.log(`[mint-mirror] watch sync (${reason})...`);
        const res = await runMintMirror({
          stateDir: cfg.server.stateDir,
          allowlist: allowlist.length > 0 ? allowlist : undefined,
          exclude: exclude.length > 0 ? exclude : undefined,
          publicUrl,
          remoteHost,
          remoteDir,
          dryRun,
          deleteRemoved,
        });
        printSummary(res, asJson);
      } catch (e) {
        console.error(`[mint-mirror] watch error: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        running = false;
        if (dirty && !stopping) {
          dirty = false;
          schedule("queued change");
        }
      }
    };

    const schedule = (reason: string) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void trigger(reason);
      }, debounceMs);
    };

    console.log(`[mint-mirror] watching ${sitesDir} (mode=${dryRun ? "dry-run" : "live"}, interval=${intervalSec}s, debounce=${debounceMs}ms)`);
    await trigger("initial");

    const watchers: ReturnType<typeof fsWatch>[] = [];
    if (existsSync(sitesDir)) {
      watchers.push(fsWatch(sitesDir, { recursive: true }, (_ev, filename) => schedule(`fs:${filename ?? "sites"}`)));
    }
    if (existsSync(sitesJson)) {
      watchers.push(fsWatch(sitesJson, () => schedule("fs:sites.json")));
    }

    const poll = setInterval(() => {
      void trigger("poll");
    }, intervalSec * 1000);

    const shutdown = () => {
      stopping = true;
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      for (const w of watchers) {
        try { w.close(); } catch {}
      }
      console.log("[mint-mirror] watch stopped.");
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  console.error(`Unknown command: ${cmd}. Use plan | mirror | watch | status`);
  process.exit(1);
}

main().catch((e) => {
  console.error(`[mint-mirror] fatal: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
