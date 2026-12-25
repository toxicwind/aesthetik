/**
 * Lightweight #pens-manifest extraction and validation for static sites.
 * Zero external dependencies and zero hardcoded private addresses.
 */

export type PensSnapshotMode = "static-first" | "live-first" | "snapshot-only";
export type PensHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface PensManifestEndpoint {
  id: string;
  method: PensHttpMethod;
  url: string;
  fallbackKey?: string;
}

export interface PensManifestAction {
  id: string;
  label: string;
  endpointId: string;
  confirm?: boolean;
}

export interface PensPageManifest {
  version: "1";
  slug: string;
  title: string;
  sourceDocs: string[];
  endpoints: PensManifestEndpoint[];
  actions: PensManifestAction[];
  snapshotMode: PensSnapshotMode;
}

const VALID_METHODS = new Set<string>(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const VALID_MODES = new Set<string>(["static-first", "live-first", "snapshot-only"]);

const MANIFEST_SCRIPT_RE =
  /<script\b[^>]*\bid=["']pens-manifest["'][^>]*\btype=["']application\/json["'][^>]*>([\s\S]*?)<\/script>|<script\b[^>]*\btype=["']application\/json["'][^>]*\bid=["']pens-manifest["'][^>]*>([\s\S]*?)<\/script>/i;

export function validatePensManifest(raw: unknown): { ok: true; manifest: PensPageManifest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "manifest must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== "1") return { ok: false, error: "version must be \"1\"" };
  if (typeof obj.slug !== "string" || !obj.slug.trim()) return { ok: false, error: "slug must be a non-empty string" };
  if (typeof obj.title !== "string" || !obj.title.trim()) return { ok: false, error: "title must be a non-empty string" };
  if (!Array.isArray(obj.sourceDocs) || !obj.sourceDocs.every((d) => typeof d === "string")) {
    return { ok: false, error: "sourceDocs must be an array of strings" };
  }
  if (!Array.isArray(obj.endpoints)) return { ok: false, error: "endpoints must be an array" };
  if (!Array.isArray(obj.actions)) return { ok: false, error: "actions must be an array" };
  if (typeof obj.snapshotMode !== "string" || !VALID_MODES.has(obj.snapshotMode)) {
    return { ok: false, error: "snapshotMode must be static-first, live-first, or snapshot-only" };
  }

  for (const ep of obj.endpoints) {
    if (!ep || typeof ep !== "object") return { ok: false, error: "each endpoint must be an object" };
    const e = ep as Record<string, unknown>;
    if (typeof e.id !== "string" || !e.id) return { ok: false, error: "endpoint.id must be a non-empty string" };
    if (typeof e.method !== "string" || !VALID_METHODS.has(e.method)) return { ok: false, error: `invalid endpoint method for ${e.id}` };
    if (typeof e.url !== "string" || !e.url) return { ok: false, error: `endpoint.url missing for ${e.id}` };
  }

  for (const act of obj.actions) {
    if (!act || typeof act !== "object") return { ok: false, error: "each action must be an object" };
    const a = act as Record<string, unknown>;
    if (typeof a.id !== "string" || !a.id) return { ok: false, error: "action.id must be a non-empty string" };
    if (typeof a.label !== "string" || !a.label) return { ok: false, error: `action.label missing for ${a.id}` };
    if (typeof a.endpointId !== "string" || !a.endpointId) return { ok: false, error: `action.endpointId missing for ${a.id}` };
  }

  return { ok: true, manifest: obj as unknown as PensPageManifest };
}

export function extractPensManifest(
  html: string,
): { hasManifest: false } | { hasManifest: true; ok: true; manifest: PensPageManifest } | { hasManifest: true; ok: false; error: string } {
  const match = MANIFEST_SCRIPT_RE.exec(html);
  if (!match) return { hasManifest: false };
  const rawJson = (match[1] ?? match[2] ?? "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return { hasManifest: true, ok: false, error: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  const validated = validatePensManifest(parsed);
  if (!validated.ok) return { hasManifest: true, ok: false, error: validated.error };
  return { hasManifest: true, ok: true, manifest: validated.manifest };
}
