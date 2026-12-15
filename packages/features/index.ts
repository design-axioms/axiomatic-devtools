/**
 * `@design-axioms/features` — Zero-runtime-dependency feature manifest schema,
 * validator, and build-time channel compiler for Axiomatic packages.
 *
 * Implements the Ember tri-state (`true` | `null` | `false`) + Rust stability
 * contract described in RFC 0003:
 *   - `stable` channel includes ONLY `enabled: true` features.
 *   - `nightly` channel includes `enabled: true` AND `enabled: null` features.
 *   - `enabled: false` features are physically absent from every channel.
 */
import { readFileSync } from "node:fs";

export type BuildChannel = "stable" | "nightly";

export type FeatureStage =
  | "proposed"
  | "exploring"
  | "accepted"
  | "stabilizing"
  | "stable"
  | "withdrawn";

export interface FeatureEntry {
  /** Ember tri-state: `true` (all channels), `null` (nightly-only), `false` (disabled). */
  readonly enabled: boolean | null;
  readonly stage: FeatureStage;
  readonly title: string;
  readonly tracking: string;
  readonly activation: "explicit" | "default";
  readonly entries?: {
    readonly js?: string;
    readonly css?: string;
  };
  readonly docs?: string;
  readonly introduced?: string;
}

export interface FeatureManifest {
  readonly $schema?: string;
  readonly schemaVersion: 1;
  readonly package: string;
  readonly features: Record<string, FeatureEntry>;
}

const FLAG_NAME_RE = /^AXM_[A-Z0-9]+_[A-Z0-9_]+$/;
const FORBIDDEN_SEGMENTS = ["EXPERIMENTAL", "NIGHTLY", "CANARY"];

/** Validates a `FeatureManifest` and throws on naming or lifecycle violations. */
export function validateManifest(manifest: FeatureManifest): void {
  if (manifest.schemaVersion !== 1) {
    throw new Error(
      `Unsupported features.json schemaVersion: ${String(manifest.schemaVersion)}`,
    );
  }
  if (!manifest.package || typeof manifest.package !== "string") {
    throw new Error("features.json must specify a non-empty `package` name");
  }
  for (const [name, entry] of Object.entries(manifest.features)) {
    if (!FLAG_NAME_RE.test(name)) {
      throw new Error(
        `Invalid feature flag name "${name}": must match AXM_<DOMAIN>_<CAPABILITY>`,
      );
    }
    const parts = name.split("_");
    for (const seg of FORBIDDEN_SEGMENTS) {
      if (parts.includes(seg)) {
        throw new Error(
          `Feature flag "${name}" must not contain "${seg}" (stability belongs in \`stage\`, not the flag name)`,
        );
      }
    }
    if (entry.stage === "stable" && entry.enabled !== true) {
      throw new Error(
        `Feature "${name}" has stage="stable" but enabled=${String(entry.enabled)} (must be true)`,
      );
    }
    if (entry.stage === "withdrawn" && entry.enabled !== false) {
      throw new Error(
        `Feature "${name}" has stage="withdrawn" but enabled=${String(entry.enabled)} (must be false)`,
      );
    }
    if (entry.enabled === null && !/^https?:\/\//.test(entry.tracking)) {
      throw new Error(
        `Nightly feature "${name}" must provide an https:// tracking issue URL`,
      );
    }
  }
}

/** Loads and validates a `features.json` file from disk. */
export function loadManifest(path: string): FeatureManifest {
  const raw = JSON.parse(readFileSync(path, "utf8")) as FeatureManifest;
  validateManifest(raw);
  return raw;
}

/** Resolves each flag to a concrete compile-time boolean for `channel`. */
export function resolveChannelFlags(
  manifest: FeatureManifest,
  channel: BuildChannel,
): Record<string, boolean> {
  validateManifest(manifest);
  const out: Record<string, boolean> = {};
  for (const [name, entry] of Object.entries(manifest.features)) {
    if (entry.enabled === true) out[name] = true;
    else if (entry.enabled === false) out[name] = false;
    else out[name] = channel === "nightly";
  }
  return out;
}

/** Returns an `esbuild` `define` map (`{ "globalThis.__AXM_FEATURE_<NAME>": "true"|"false" }`). */
export function esbuildDefines(
  manifest: FeatureManifest,
  channel: BuildChannel,
): Record<string, string> {
  const resolved = resolveChannelFlags(manifest, channel);
  const defines: Record<string, string> = {
    "globalThis.__AXM_CHANNEL__": JSON.stringify(channel),
  };
  for (const [name, enabled] of Object.entries(resolved)) {
    defines[`globalThis.__AXM_FEATURE_${name}`] = enabled ? "true" : "false";
  }
  return defines;
}

/** Returns the active experimental JS/CSS entrypoints for `channel`. */
export function activeExperimentalEntries(
  manifest: FeatureManifest,
  channel: BuildChannel,
): Array<{
  readonly flag: string;
  readonly js?: string;
  readonly css?: string;
}> {
  const resolved = resolveChannelFlags(manifest, channel);
  const out: Array<{ flag: string; js?: string; css?: string }> = [];
  for (const [flag, entry] of Object.entries(manifest.features)) {
    if (!resolved[flag] || !entry.entries) continue;
    out.push({
      flag,
      ...(entry.entries.js ? { js: entry.entries.js } : {}),
      ...(entry.entries.css ? { css: entry.entries.css } : {}),
    });
  }
  return out;
}

/** Generates a typed TypeScript constants module for `channel`. */
export function generateFeaturesModule(
  manifest: FeatureManifest,
  channel: BuildChannel,
): string {
  const resolved = resolveChannelFlags(manifest, channel);
  const lines = [
    "// Generated by @design-axioms/features — do not edit by hand.",
    `export const AXM_CHANNEL = ${JSON.stringify(channel)} as const;`,
    "",
  ];
  for (const [name, enabled] of Object.entries(resolved)) {
    lines.push(
      `export const ${name} = ${enabled ? "true" : "false"} as const;`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
