/**
 * `@design-axioms/features` — Zero-runtime-dependency feature manifest schema,
 * validator, and build-time channel compiler for Axiomatic packages.
 *
 * Implements an ordered release-channel ladder for code-backed feature flags:
 *   `off` < `nightly` < `alpha` < `beta` < `stable`
 *   (Future work: an `lts` channel above `stable` as the soak point before
 *    removing a graduated flag from source.)
 *
 * Building for channel `C` compiles in every flag whose `channel >= C` and
 * dead-code-strips every flag below `C` (`off` is always stripped).
 */
import { readFileSync } from "node:fs";

export const CHANNEL_ORDER = [
  "off",
  "nightly",
  "alpha",
  "beta",
  "stable",
] as const;

export type FeatureChannel = (typeof CHANNEL_ORDER)[number];

export type BuildChannel = Exclude<FeatureChannel, "off">;

export const BUILD_CHANNELS: readonly BuildChannel[] = [
  "nightly",
  "alpha",
  "beta",
  "stable",
];

export interface FeatureEntry {
  /** Minimum release channel where this code-backed flag compiles in (`off` = compiled out everywhere). */
  readonly channel: FeatureChannel;
  readonly title: string;
  readonly tracking: string;
  readonly activation: "explicit" | "default";
  readonly entries?: {
    readonly js?: string;
    readonly css?: string;
  };
  readonly docs?: string;
  /** First release where this flag shipped (e.g. `"0.1.0-nightly"` or `"0.1.0-alpha.7"`). */
  readonly introduced?: string;
  /** First `stable` release version where this flag graduated (tracks post-LTS flag cleanup). */
  readonly since?: string;
}

export interface FeatureManifest {
  readonly $schema?: string;
  readonly schemaVersion: 2;
  readonly package: string;
  readonly features: Record<string, FeatureEntry>;
}

const FLAG_NAME_RE = /^AXM_[A-Z0-9]+_[A-Z0-9_]+$/;
const FORBIDDEN_SEGMENTS = [
  "EXPERIMENTAL",
  "NIGHTLY",
  "CANARY",
  "ALPHA",
  "BETA",
  "STABLE",
  "LTS",
];

/** Type guard for compile-time `BuildChannel` values (`nightly | alpha | beta | stable`). */
export function isBuildChannel(value: string): value is BuildChannel {
  return (BUILD_CHANNELS as readonly string[]).includes(value);
}

/** Returns `true` when a flag at `featureChannel` should be compiled into `buildChannel`. */
export function isChannelIncluded(
  featureChannel: FeatureChannel,
  buildChannel: BuildChannel,
): boolean {
  if (featureChannel === "off") return false;
  return (
    CHANNEL_ORDER.indexOf(featureChannel) >= CHANNEL_ORDER.indexOf(buildChannel)
  );
}

/** Validates a `FeatureManifest` and throws on naming or channel contract violations. */
export function validateManifest(manifest: FeatureManifest): void {
  if (manifest.schemaVersion !== 2) {
    throw new Error(
      `Unsupported features.json schemaVersion: ${String(manifest.schemaVersion)} (expected 2)`,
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
          `Feature flag "${name}" must not contain "${seg}" (release maturity belongs in \`channel\`, not the flag name)`,
        );
      }
    }
    if (!(CHANNEL_ORDER as readonly string[]).includes(entry.channel)) {
      throw new Error(
        `Feature "${name}" has invalid channel "${String(entry.channel)}" (expected one of ${CHANNEL_ORDER.join(", ")})`,
      );
    }
    if (!/^https?:\/\//.test(entry.tracking)) {
      throw new Error(
        `Feature "${name}" must provide an https:// tracking issue URL`,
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
    out[name] = isChannelIncluded(entry.channel, channel);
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

/** Returns active experimental JS/CSS entrypoints included in `channel`. */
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
