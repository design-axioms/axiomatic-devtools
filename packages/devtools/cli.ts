import { chromium } from "@playwright/test";
import { auditUrl, DEFAULT_VIEWPORTS } from "./playwright.ts";

function printHelp(): void {
  console.log(`axm-devtools — Cross-pillar audit CLI for Axiomatic

Usage:
  axm-devtools audit <url> [--json] [--no-interaction] [--no-latch]

Checks (v0):
  1. Document + container-level horizontal overflow attribution
  2. Zoom readiness (px vs rem rules + 200% root font-size scaling delta)
  3. Spacing Algebra gap provenance (inner >= outer) + live Layout telemetry
  4. Path-independence latch & ResizeObserver loop detection
  5. Unified @design-axioms/interaction visible-only audit pass
`);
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
  const checkLatch = !args.includes("--no-latch");

  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const result = await auditUrl(page, url, DEFAULT_VIEWPORTS, {
      interaction,
      checkLatch,
    });

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Axiomatic DevTools Audit — ${result.url}\n`);
      for (const r of result.reports) {
        const errs = r.findings.filter((f) => f.severity === "error").length;
        const warns = r.findings.filter((f) => f.severity === "warning").length;
        const status = errs > 0 ? "FAIL" : warns > 0 ? "WARN" : "PASS";
        console.log(
          `[${status}] ${r.viewport.name} (${r.viewport.width}x${r.viewport.height}, scale=${r.viewport.fontScale ?? 1}x) · body=${r.engine.zoomReadiness.bodyFontSizePx}px · overflow=${r.engine.documentOverflowPx}px · groups=${r.engine.layoutGroups.length} · errors=${errs} warnings=${warns}`,
        );
        for (const f of r.findings.slice(0, 8)) {
          console.log(
            `   - [${f.severity}:${f.check}] ${f.selector}: ${f.message}`,
          );
        }
        if (r.findings.length > 8) {
          console.log(
            `   ... and ${r.findings.length - 8} more findings (use --json for full output)`,
          );
        }
      }
      if (result.zoomDeltaFindings.length > 0) {
        console.log("\nZoom scaling delta:");
        for (const f of result.zoomDeltaFindings) {
          console.log(`   - [${f.severity}:${f.check}] ${f.message}`);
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
