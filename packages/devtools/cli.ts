import { chromium } from "@playwright/test";
import {
  auditUrl,
  DEFAULT_VIEWPORTS,
  type ColorSchemePreference,
  type NavigationWaitUntil,
} from "./playwright.ts";

function printHelp(): void {
  console.log(`axm-devtools — Cross-pillar audit CLI for Axiomatic

Usage:
  axm-devtools audit <url> [--json] [--no-interaction] [--no-probe] [--probe-clicks] [--no-latch] [--dark | --color-scheme=light|dark] [--forced-colors] [--wait-until=load|domcontentloaded|networkidle|commit] [--experimental[=a,b]]

Checks (stable):
  1. Document + container-level horizontal overflow attribution
  2. Zoom readiness (px vs rem rules + 200% root font-size scaling delta)
  3. Spacing Algebra gap provenance (inner > outer) + live Layout telemetry
  4. Sibling Switcher coherence (divergent row vs column peer arrangements)
  5. Path-independence latch & ResizeObserver loop detection
  6. Unified @design-axioms/interaction static + Layer 1b behavioral probes (Tab/Escape/resize)

Options:
  --json                       Emit full JSON report (including checkStatuses)
  --no-interaction             Skip @design-axioms/interaction pass
  --no-probe                   Skip Layer 1b behavioral probes (Tab, Escape, resize)
  --probe-clicks               Also click safe toggle buttons for label-swap detection
  --no-latch                   Skip width-sweep path-independence latch check
  --dark                       Shorthand for --color-scheme=dark
  --color-scheme=light|dark    Emulate @media (prefers-color-scheme) during the audit
  --forced-colors              Emulate @media (forced-colors: active) during the audit
  --wait-until=<event>         Navigation readiness: load (default), domcontentloaded, networkidle, commit
  --experimental[=c1,c2]       Opt into nightly experimental checks (nightly builds only)
`);
}

function parseColorSchemeFlag(
  args: readonly string[],
): ColorSchemePreference | undefined {
  for (const arg of args) {
    if (arg === "--dark") return "dark";
    if (!arg.startsWith("--color-scheme=")) continue;
    const value = arg.slice("--color-scheme=".length).trim().toLowerCase();
    if (value === "light" || value === "dark") return value;
    throw new Error(
      `Invalid --color-scheme="${value}" (expected light or dark).`,
    );
  }
  return undefined;
}

function parseWaitUntilFlag(
  args: readonly string[],
): NavigationWaitUntil | undefined {
  for (const arg of args) {
    if (!arg.startsWith("--wait-until=")) continue;
    const value = arg.slice("--wait-until=".length).trim().toLowerCase();
    if (
      value === "load" ||
      value === "domcontentloaded" ||
      value === "networkidle" ||
      value === "commit"
    ) {
      return value;
    }
    throw new Error(
      `Invalid --wait-until="${value}" (expected load, domcontentloaded, networkidle, or commit).`,
    );
  }
  return undefined;
}

function parseExperimentalFlag(
  args: readonly string[],
): boolean | string[] | undefined {
  for (const arg of args) {
    if (arg === "--experimental") return true;
    if (arg.startsWith("--experimental=")) {
      const list = arg
        .slice("--experimental=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      return list.length > 0 ? list : true;
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printHelp();
    process.exit(0);
  }
  const cmd = args[0];
  if (cmd !== "audit" || !args[1]) {
    printHelp();
    process.exit(1);
  }

  const url = args[1];
  const asJson = args.includes("--json");
  const interaction = !args.includes("--no-interaction");
  const probe = !args.includes("--no-probe");
  const probeClicks = args.includes("--probe-clicks");
  const checkLatch = !args.includes("--no-latch");
  const forcedColors = args.includes("--forced-colors");
  const colorScheme = parseColorSchemeFlag(args);
  const experimental = parseExperimentalFlag(args);
  const waitUntil = parseWaitUntilFlag(args);

  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const result = await auditUrl(page, url, DEFAULT_VIEWPORTS, {
      interaction,
      probe,
      ...(probeClicks ? { probeClicks: true } : {}),
      checkLatch,
      ...(colorScheme ? { colorScheme } : {}),
      ...(forcedColors ? { forcedColors: true } : {}),
      ...(experimental !== undefined ? { experimental } : {}),
      ...(waitUntil ? { waitUntil } : {}),
    });

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const channel = result.reports[0]?.engine.channel ?? "stable";
      console.log(`Axiomatic DevTools Audit (${channel}) — ${result.url}\n`);
      for (const r of result.reports) {
        const errs = r.findings.filter((f) => f.severity === "error").length;
        const warns = r.findings.filter((f) => f.severity === "warning").length;
        const status = errs > 0 ? "FAIL" : warns > 0 ? "WARN" : "PASS";
        console.log(
          `[${status}] ${r.viewport.name} (${r.viewport.width}x${r.viewport.height}, scale=${r.viewport.fontScale ?? 1}x${r.viewport.pointer === "coarse" ? ", coarse" : ""}) · body=${r.engine.zoomReadiness.bodyFontSizePx}px · overflow=${r.engine.documentOverflowPx}px · groups=${r.engine.layoutGroups.length} · errors=${errs} warnings=${warns}`,
        );
        for (const f of r.findings.slice(0, 8)) {
          const tag = f.feature
            ? `${f.severity}:${f.rule} [nightly]`
            : `${f.severity}:${f.rule}`;
          console.log(`   - [${tag}] ${f.selector}: ${f.message}`);
        }
        if (r.findings.length > 8) {
          console.log(
            `   ... and ${r.findings.length - 8} more findings (use --json for full output)`,
          );
        }
        const unsupported = r.checkStatuses.filter(
          (s) => s.status === "unsupported",
        );
        for (const u of unsupported) {
          console.log(
            `   - [unsupported:${u.check}] ${u.reason ?? "Not available in this build channel."}`,
          );
        }
      }
      if (result.zoomDeltaFindings.length > 0) {
        console.log("\nZoom scaling delta:");
        for (const f of result.zoomDeltaFindings) {
          console.log(`   - [${f.severity}:${f.rule}] ${f.message}`);
        }
      }
    }

    const totalErrors =
      result.zoomDeltaFindings.filter((f) => f.severity === "error").length +
      result.reports.reduce(
        (sum, r) =>
          sum + r.findings.filter((f) => f.severity === "error").length,
        0,
      );
    process.exitCode = totalErrors > 0 ? 1 : 0;
  } finally {
    await browser.close();
  }
}

void main();
