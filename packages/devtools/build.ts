import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  activeExperimentalEntries,
  esbuildDefines,
  generateFeaturesModule,
  loadManifest,
  type BuildChannel,
} from "../features/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "dist");
const channelRaw = process.env.AXM_CHANNEL ?? "stable";
if (channelRaw !== "stable" && channelRaw !== "nightly") {
  throw new Error(
    `Invalid AXM_CHANNEL="${channelRaw}" (expected "stable" or "nightly")`,
  );
}
const channel: BuildChannel = channelRaw;
const manifest = loadManifest(join(here, "features.json"));
const defines = esbuildDefines(manifest, channel);
const defineFlags = Object.entries(defines).flatMap(([k, v]) => [
  `--define:${k}=${v}`,
]);

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

// 1. Emit channel-specific typed constants module
writeFileSync(
  join(distDir, "features.generated.ts"),
  generateFeaturesModule(manifest, channel),
  "utf8",
);

const esbuildBin = join(here, "..", "..", "node_modules", ".bin", "esbuild");
const tscBin = join(here, "..", "..", "node_modules", ".bin", "tsc");

// 2. Emit declarations via tsc
execFileSync(tscBin, ["-p", join(here, "tsconfig.json")], {
  cwd: here,
  stdio: "inherit",
});
// In stable builds, physically strip any experimental .d.ts files
if (channel === "stable" && existsSync(join(distDir, "experimental"))) {
  rmSync(join(distDir, "experimental"), { recursive: true, force: true });
}

// 3. Bundle release-channel ESM entrypoints (index, engine, playwright, overlay)
execFileSync(
  esbuildBin,
  [
    "index.ts",
    "engine.ts",
    "playwright.ts",
    "overlay.ts",
    "--bundle",
    "--splitting",
    "--minify-syntax",
    "--format=esm",
    "--platform=neutral",
    "--main-fields=module,main",
    "--external:node:*",
    "--external:@design-axioms/interaction",
    "--external:@design-axioms/interaction/*",
    "--external:@playwright/test",
    "--target=es2024",
    "--outdir=dist",
    "--chunk-names=chunks/[name]-[hash]",
    ...defineFlags,
  ],
  { cwd: here, stdio: "inherit" },
);

// 4. Bundle CLI and ensure executable bit so npm keeps `bin["axm-devtools"]`
execFileSync(
  esbuildBin,
  [
    "cli.ts",
    "--bundle",
    "--minify-syntax",
    "--format=esm",
    "--platform=node",
    "--external:@design-axioms/interaction",
    "--external:@design-axioms/interaction/*",
    "--external:@playwright/test",
    "--target=es2024",
    "--outfile=dist/cli.js",
    "--banner:js=#!/usr/bin/env node",
    ...defineFlags,
  ],
  { cwd: here, stdio: "inherit" },
);
chmodSync(join(distDir, "cli.js"), 0o755);

// 5. Bundle browser IIFE for Playwright injection
execFileSync(
  esbuildBin,
  [
    "engine.ts",
    "--bundle",
    "--minify-syntax",
    "--format=iife",
    "--global-name=__axmDevtools",
    "--platform=browser",
    "--target=es2024",
    "--outfile=dist/engine.iife.js",
    ...defineFlags,
  ],
  { cwd: here, stdio: "inherit" },
);

// 6. Nightly-only experimental entrypoints (physically absent from stable builds)
const expEntries = activeExperimentalEntries(manifest, channel);
if (channel === "nightly" && expEntries.length > 0) {
  const expSources = expEntries
    .map((e) => e.js)
    .filter((p): p is string => Boolean(p))
    .map((p) => `${p}.ts`);
  if (expSources.length > 0) {
    execFileSync(
      esbuildBin,
      [
        ...expSources,
        "--bundle",
        "--format=esm",
        "--platform=neutral",
        "--target=es2024",
        "--outdir=dist/experimental",
        ...defineFlags,
      ],
      { cwd: here, stdio: "inherit" },
    );
  }
}

console.log(
  `Built @design-axioms/devtools (${channel} channel, ${expEntries.length} experimental entrypoints).`,
);
