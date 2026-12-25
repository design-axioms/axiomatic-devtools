import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  activeExperimentalEntries,
  esbuildDefines,
  isChannelIncluded,
  loadManifest,
  resolveChannelFlags,
  validateManifest,
  type FeatureManifest,
} from "../packages/features/index.ts";

describe("@design-axioms/features manifest compiler", () => {
  const manifestPath = join(
    process.cwd(),
    "packages",
    "devtools",
    "features.json",
  );

  it("loads and validates devtools features.json across nightly, alpha, beta, and stable channels", () => {
    const manifest = loadManifest(manifestPath);
    const nightlyFlags = resolveChannelFlags(manifest, "nightly");
    const alphaFlags = resolveChannelFlags(manifest, "alpha");
    const betaFlags = resolveChannelFlags(manifest, "beta");
    const stableFlags = resolveChannelFlags(manifest, "stable");

    assert.equal(nightlyFlags.AXM_DEVTOOLS_STICKY_VIEWPORT, true);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_SIBLING_COHERENCE, true);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_OPTICAL_GROUPING, true);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_FORCED_COLORS_STATE, true);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_COLOR_CONTRAST, true);

    assert.equal(alphaFlags.AXM_DEVTOOLS_STICKY_VIEWPORT, true);
    assert.equal(alphaFlags.AXM_DEVTOOLS_SIBLING_COHERENCE, true);
    assert.equal(alphaFlags.AXM_DEVTOOLS_OPTICAL_GROUPING, true);
    assert.equal(alphaFlags.AXM_DEVTOOLS_FORCED_COLORS_STATE, true);
    assert.equal(alphaFlags.AXM_DEVTOOLS_COLOR_CONTRAST, true);

    assert.equal(betaFlags.AXM_DEVTOOLS_STICKY_VIEWPORT, false);
    assert.equal(betaFlags.AXM_DEVTOOLS_SIBLING_COHERENCE, false);
    assert.equal(betaFlags.AXM_DEVTOOLS_OPTICAL_GROUPING, false);
    assert.equal(betaFlags.AXM_DEVTOOLS_FORCED_COLORS_STATE, false);
    assert.equal(betaFlags.AXM_DEVTOOLS_COLOR_CONTRAST, false);
    assert.equal(stableFlags.AXM_DEVTOOLS_STICKY_VIEWPORT, false);
    assert.equal(stableFlags.AXM_DEVTOOLS_SIBLING_COHERENCE, false);
    assert.equal(stableFlags.AXM_DEVTOOLS_OPTICAL_GROUPING, false);
    assert.equal(stableFlags.AXM_DEVTOOLS_FORCED_COLORS_STATE, false);
    assert.equal(stableFlags.AXM_DEVTOOLS_COLOR_CONTRAST, false);

    assert.equal(isChannelIncluded("off", "nightly"), false);
    assert.equal(isChannelIncluded("stable", "alpha"), true);
    assert.equal(isChannelIncluded("beta", "alpha"), true);
    assert.equal(isChannelIncluded("alpha", "beta"), false);

    assert.equal(activeExperimentalEntries(manifest, "nightly").length, 0);
    assert.equal(activeExperimentalEntries(manifest, "alpha").length, 0);
    assert.equal(activeExperimentalEntries(manifest, "beta").length, 0);
    assert.equal(activeExperimentalEntries(manifest, "stable").length, 0);

    const defines = esbuildDefines(manifest, "alpha");
    assert.equal(defines["globalThis.__AXM_CHANNEL__"], '"alpha"');
    assert.equal(
      defines["globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT"],
      "true",
    );
    assert.equal(
      defines["globalThis.__AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING"],
      "true",
    );
    assert.equal(
      defines["globalThis.__AXM_FEATURE_AXM_DEVTOOLS_COLOR_CONTRAST"],
      "true",
    );
    assert.equal(
      defines["globalThis.__AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE"],
      "true",
    );
  });

  it("rejects forbidden stability words in flag names and invalid channels or tracking URLs", () => {
    const badName: FeatureManifest = {
      schemaVersion: 2,
      package: "@design-axioms/test",
      features: {
        AXM_DEVTOOLS_EXPERIMENTAL_FOO: {
          channel: "nightly",
          title: "Bad name",
          tracking:
            "https://github.com/design-axioms/axiomatic-devtools/issues/21",
          activation: "explicit",
        },
      },
    };
    assert.throws(() => validateManifest(badName), /EXPERIMENTAL/);

    const badChannel = {
      schemaVersion: 2,
      package: "@design-axioms/test",
      features: {
        AXM_DEVTOOLS_FOO: {
          channel: "canary",
          title: "Bad channel",
          tracking:
            "https://github.com/design-axioms/axiomatic-devtools/issues/21",
          activation: "explicit",
        },
      },
    } as unknown as FeatureManifest;
    assert.throws(() => validateManifest(badChannel), /invalid channel/i);

    const badTracking: FeatureManifest = {
      schemaVersion: 2,
      package: "@design-axioms/test",
      features: {
        AXM_DEVTOOLS_FOO: {
          channel: "nightly",
          title: "Missing tracking URL",
          tracking: "issues/21",
          activation: "explicit",
        },
      },
    };
    assert.throws(() => validateManifest(badTracking), /https:\/\//);
  });

  it("matches physical dist/experimental presence to AXM_CHANNEL", () => {
    const expDir = join(
      process.cwd(),
      "packages",
      "devtools",
      "dist",
      "experimental",
    );
    assert.equal(
      existsSync(join(expDir, "sticky-viewport.js")),
      false,
      "alpha-channel sticky-viewport must not be emitted in dist/experimental",
    );
    assert.equal(
      existsSync(join(expDir, "sibling-coherence.js")),
      false,
      "alpha-channel sibling-coherence must not be emitted in dist/experimental",
    );
    assert.equal(
      existsSync(join(expDir, "optical-grouping.js")),
      false,
      "alpha-channel optical-grouping must not be emitted in dist/experimental",
    );
    assert.equal(
      existsSync(join(expDir, "color-contrast.js")),
      false,
      "alpha-channel color-contrast must not be emitted in dist/experimental",
    );
    assert.equal(
      existsSync(join(expDir, "forced-colors-state.js")),
      false,
      "alpha-channel forced-colors-state must not be emitted in dist/experimental",
    );
  });
});
