import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  activeExperimentalEntries,
  esbuildDefines,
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

  it("loads and validates devtools features.json across stable and nightly channels", () => {
    const manifest = loadManifest(manifestPath);
    const stableFlags = resolveChannelFlags(manifest, "stable");
    const nightlyFlags = resolveChannelFlags(manifest, "nightly");

    assert.equal(stableFlags.AXM_DEVTOOLS_STICKY_VIEWPORT, false);
    assert.equal(stableFlags.AXM_DEVTOOLS_SIBLING_COHERENCE, true);
    assert.equal(stableFlags.AXM_DEVTOOLS_FORCED_COLORS_STATE, false);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_STICKY_VIEWPORT, true);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_SIBLING_COHERENCE, true);
    assert.equal(nightlyFlags.AXM_DEVTOOLS_FORCED_COLORS_STATE, true);

    assert.equal(activeExperimentalEntries(manifest, "stable").length, 0);
    assert.equal(activeExperimentalEntries(manifest, "nightly").length, 3);

    const defines = esbuildDefines(manifest, "stable");
    assert.equal(
      defines["globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT"],
      "false",
    );
  });

  it("rejects forbidden stability words in flag names and invalid stage/enabled pairs", () => {
    const badName: FeatureManifest = {
      schemaVersion: 1,
      package: "@design-axioms/test",
      features: {
        AXM_DEVTOOLS_EXPERIMENTAL_FOO: {
          enabled: null,
          stage: "exploring",
          title: "Bad name",
          tracking:
            "https://github.com/design-axioms/axiomatic-devtools/issues/1",
          activation: "explicit",
        },
      },
    };
    assert.throws(() => validateManifest(badName), /EXPERIMENTAL/);

    const badStage: FeatureManifest = {
      schemaVersion: 1,
      package: "@design-axioms/test",
      features: {
        AXM_DEVTOOLS_FOO: {
          enabled: null,
          stage: "stable",
          title: "Bad stage",
          tracking:
            "https://github.com/design-axioms/axiomatic-devtools/issues/1",
          activation: "explicit",
        },
      },
    };
    assert.throws(() => validateManifest(badStage), /must be true/);
  });

  it("matches physical dist/experimental presence to AXM_CHANNEL", () => {
    const expDir = join(
      process.cwd(),
      "packages",
      "devtools",
      "dist",
      "experimental",
    );
    const isNightly = process.env.AXM_CHANNEL === "nightly";
    assert.equal(
      existsSync(join(expDir, "sticky-viewport.js")),
      isNightly,
      `expected sticky-viewport.js presence to be ${isNightly}`,
    );
    assert.equal(
      existsSync(join(expDir, "sibling-coherence.js")),
      false,
      "graduated sibling-coherence must not be emitted in dist/experimental",
    );
    assert.equal(
      existsSync(join(expDir, "optical-grouping.js")),
      isNightly,
      `expected optical-grouping.js presence to be ${isNightly}`,
    );
    assert.equal(
      existsSync(join(expDir, "forced-colors-state.js")),
      isNightly,
      `expected forced-colors-state.js presence to be ${isNightly}`,
    );
  });
});
