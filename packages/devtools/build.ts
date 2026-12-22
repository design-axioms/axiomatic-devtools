import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  activeExperimentalEntries,
  BUILD_CHANNELS,
  esbuildDefines,
  isBuildChannel,
  loadManifest,
  type BuildChannel,
} from "../features/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, "dist");
const channelRaw = process.env.AXM_CHANNEL ?? "alpha";
if (!isBuildChannel(channelRaw)) {
  throw new Error(
    `Invalid AXM_CHANNEL="${channelRaw}" (expected one of ${BUILD_CHANNELS.join(", ")})`,
  );
}
const channel: BuildChannel = channelRaw;
const manifest = loadManifest(join(here, "features.json"));
const defines = esbuildDefines(manifest, channel);
const expEntries = activeExperimentalEntries(manifest, channel);
const defineFlags = Object.entries(defines).flatMap(([k, v]) => [
  `--define:${k}=${v}`,
]);

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

const esbuildBin = join(here, "..", "..", "node_modules", ".bin", "esbuild");
const tscBin = join(here, "..", "..", "node_modules", ".bin", "tsc");

// 1. Emit declarations via tsc
execFileSync(tscBin, ["-p", join(here, "tsconfig.json")], {
  cwd: here,
  stdio: "inherit",
});
// Strip experimental .d.ts files whenever this channel compiles no experimental entrypoints
if (expEntries.length === 0 && existsSync(join(distDir, "experimental"))) {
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

// 6. Experimental entrypoints compiled into this channel (physically absent when none are included)
if (expEntries.length > 0) {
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
