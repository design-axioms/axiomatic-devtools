/**
 * Playwright runner for `@design-axioms/devtools`.
 *
 * Orchestrates the 5 v0 checks across a live Playwright `Page`:
 *   1. Document + container-level horizontal overflow attribution
 *   2. Zoom readiness + real 200% root font-scale delta verification
 *   3. Spacing Algebra gap provenance + live Axiomatic Layout group telemetry
 *   4. Path-independence latch & `ResizeObserver` loop detector
 *   5. Unified `@design-axioms/interaction` visible-only target/a11y audit pass
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { audit as auditInteraction } from "@design-axioms/interaction/playwright";
import type {
  DevtoolsFinding,
  EngineAuditResult,
  LayoutGroupSnapshot,
} from "./engine.ts";

export interface ViewportSpec {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly fontScale?: number;
}

export const DEFAULT_VIEWPORTS: readonly ViewportSpec[] = [
  { name: "desktop-1440", width: 1440, height: 900, fontScale: 1 },
  { name: "split-1024", width: 1024, height: 900, fontScale: 1 },
  { name: "tablet-768", width: 768, height: 1024, fontScale: 1 },
  { name: "mobile-390", width: 390, height: 844, fontScale: 1 },
  { name: "zoom200-1440", width: 1440, height: 900, fontScale: 2 },
];

export interface PageAuditOptions {
  /** Include `@design-axioms/interaction` visible-only target/a11y pass (default: true). */
  readonly interaction?: boolean;
  /** Run path-independence latch check by sweeping wide -> narrow -> target (default: false on single page, true in multi-viewport). */
  readonly checkLatch?: boolean;
  /** Font scale multiplier applied to `html` (default: 1). */
  readonly fontScale?: number;
}

export interface PageAuditReport {
  readonly viewport: ViewportSpec;
  readonly engine: EngineAuditResult;
  readonly interactionFindingCount: number;
  readonly resizeObserverLoops: readonly string[];
  readonly findings: readonly DevtoolsFinding[];
}

declare global {
  interface Window {
    __axmDevtools?: {
      runEngineAudit(doc?: Document): EngineAuditResult;
    };
  }
}

let cachedEngineBundle: string | undefined;
function engineBundleSource(): string {
  if (!cachedEngineBundle) {
    const here = dirname(fileURLToPath(import.meta.url));
    const direct = join(here, "engine.iife.js");
    const built = join(here, "dist", "engine.iife.js");
    cachedEngineBundle = readFileSync(
      existsSync(direct) ? direct : built,
      "utf8",
    );
  }
  return cachedEngineBundle;
}

async function ensureEngineInjected(page: Page): Promise<void> {
  const ready = await page.evaluate(() => Boolean(window.__axmDevtools));
  if (!ready) {
    await page.addScriptTag({ content: engineBundleSource() });
  }
}

function layoutSignature(groups: readonly LayoutGroupSnapshot[]): string {
  return groups
    .map(
      (g) =>
        `${g.selector}|${g.kind}|${g.arrangement ?? ""}|${g.columns ?? ""}`,
    )
    .join("\n");
}

/** Runs all v0 checks on an already-navigated Playwright `Page`. */
export async function auditPage(
  page: Page,
  viewport: ViewportSpec,
  options: PageAuditOptions = {},
): Promise<PageAuditReport> {
  const loops: string[] = [];
  const onError = (err: Error) => {
    if (/ResizeObserver/i.test(err.message)) loops.push(err.message);
  };
  page.on("pageerror", onError);

  try {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const fontScale = options.fontScale ?? viewport.fontScale ?? 1;
    await page.evaluate((scale) => {
      const id = "__axm_devtools_font_scale";
      let tag = document.getElementById(id) as HTMLStyleElement | null;
      if (scale === 1) {
        tag?.remove();
      } else {
        if (!tag) {
          tag = document.createElement("style");
          tag.id = id;
          document.head.append(tag);
        }
        tag.textContent = `html { font-size: ${scale * 100}% !important; }`;
      }
    }, fontScale);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);

    await ensureEngineInjected(page);
    const engine = await page.evaluate(() =>
      window.__axmDevtools!.runEngineAudit(document),
    );

    const findings: DevtoolsFinding[] = [...engine.findings];

    // Check 4: Path-independence latch detection (widen -> return to target and compare decisions)
    if (options.checkLatch && engine.layoutGroups.length > 0) {
      const baselineSig = layoutSignature(engine.layoutGroups);
      const probeWidth = viewport.width >= 1000 ? 390 : 1440;
      await page.setViewportSize({
        width: probeWidth,
        height: viewport.height,
      });
      await page.waitForTimeout(180);
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.waitForTimeout(220);
      const afterSweep = await page.evaluate(() =>
        window.__axmDevtools!.runEngineAudit(document),
      );
      if (layoutSignature(afterSweep.layoutGroups) !== baselineSig) {
        findings.push({
          check: "layout-latch",
          severity: "error",
          selector: "body",
          message: `Path-dependent layout latch detected after sweeping ${viewport.width}px -> ${probeWidth}px -> ${viewport.width}px.`,
          details: {
            before: engine.layoutGroups.map((g) => ({
              selector: g.selector,
              arrangement: g.arrangement,
              columns: g.columns,
            })),
            after: afterSweep.layoutGroups.map((g) => ({
              selector: g.selector,
              arrangement: g.arrangement,
              columns: g.columns,
            })),
          },
        });
      }
    }

    for (const msg of loops) {
      findings.push({
        check: "resize-observer-loop",
        severity: "error",
        selector: "window",
        message: `ResizeObserver loop error: ${msg}`,
      });
    }

    // Check 5: Unified `@design-axioms/interaction` audit pass (visible-only)
    let interactionFindingCount = 0;
    if (options.interaction !== false) {
      try {
        const res = await auditInteraction(page as never);
        const rawFindings =
          (res as { findings?: Array<Record<string, unknown>> }).findings ?? [];
        interactionFindingCount = rawFindings.length;
        for (const f of rawFindings) {
          findings.push({
            check: "interaction",
            severity:
              f.severity === "error" || f.severity === "critical"
                ? "error"
                : "warning",
            selector: String(f.selector ?? f.target ?? "document"),
            message: String(f.message ?? f.rule ?? "Interaction audit finding"),
            details: f,
          });
        }
      } catch (err) {
        findings.push({
          check: "interaction",
          severity: "info",
          selector: "document",
          message: `Interaction auditor skipped: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    return {
      viewport,
      engine,
      interactionFindingCount,
      resizeObserverLoops: loops,
      findings,
    };
  } finally {
    page.off("pageerror", onError);
  }
}

/** Runs a full multi-viewport + 200% zoom audit on `url` and verifies 200% font scaling delta. */
export async function auditUrl(
  page: Page,
  url: string,
  viewports: readonly ViewportSpec[] = DEFAULT_VIEWPORTS,
  options: Omit<PageAuditOptions, "fontScale"> = {},
): Promise<{
  readonly url: string;
  readonly reports: readonly PageAuditReport[];
  readonly zoomDeltaFindings: readonly DevtoolsFinding[];
}> {
  await page.goto(url, { waitUntil: "networkidle", timeout: 20000 });
  const reports: PageAuditReport[] = [];
  for (const vp of viewports) {
    reports.push(
      await auditPage(page, vp, {
        ...options,
        checkLatch: options.checkLatch ?? vp.fontScale === 1,
      }),
    );
  }

  // Compare 100% vs 200% body font-size delta if both are present
  const zoomDeltaFindings: DevtoolsFinding[] = [];
  const base = reports.find((r) => (r.viewport.fontScale ?? 1) === 1);
  const zoomed = reports.find((r) => (r.viewport.fontScale ?? 1) >= 2);
  if (base && zoomed) {
    const ratio =
      zoomed.engine.zoomReadiness.bodyFontSizePx /
      Math.max(1, base.engine.zoomReadiness.bodyFontSizePx);
    if (ratio < 1.5) {
      zoomDeltaFindings.push({
        check: "zoom-readiness",
        severity: "error",
        selector: "body",
        message: `200% root font-size probe scaled body font only ${ratio.toFixed(2)}x (${base.engine.zoomReadiness.bodyFontSizePx}px -> ${zoomed.engine.zoomReadiness.bodyFontSizePx}px).`,
        details: {
          baseBodyPx: base.engine.zoomReadiness.bodyFontSizePx,
          zoomedBodyPx: zoomed.engine.zoomReadiness.bodyFontSizePx,
          ratio,
        },
      });
    }
  }

  return { url, reports, zoomDeltaFindings };
}
