/**
 * Playwright runner for `@design-axioms/devtools`.
 *
 * Orchestrates the stable audit checks (plus opt-in nightly experimental checks
 * on nightly builds) across a live Playwright `Page`:
 *   1. Document + container-level horizontal overflow attribution
 *   2. Zoom readiness + real 200% root font-scale delta verification
 *   3. Spacing Algebra gap provenance + live Axiomatic Layout group telemetry
 *   4. Path-independence latch & `ResizeObserver` loop detector
 *   5. Unified `@design-axioms/interaction` visible-only target/a11y audit pass
 *   6. Optional nightly experimental checks (`options.experimental`)
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { CDPSession, Page } from "@playwright/test";
import {
  collectProbes,
  type CollectProbesOptions,
  type CollectProbesResult,
  type ObservedRuntimeEvidence,
} from "@design-axioms/interaction";
import type {
  CheckStatus,
  DevtoolsFinding,
  EngineAuditOptions,
  EngineAuditResult,
  LayoutGroupSnapshot,
} from "./engine.ts";

export type PointerRegime = "fine" | "coarse";
export type ColorSchemePreference = "light" | "dark";

export interface ViewportSpec {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly fontScale?: number;
  /** Pointer capability emulated for this viewport (`"coarse"` emulates mobile touch on Chromium). */
  readonly pointer?: PointerRegime;
  /** Emulate `@media (forced-colors: active)` during this viewport pass. */
  readonly forcedColors?: boolean;
  /** Emulate `@media (prefers-color-scheme: light | dark)` during this viewport pass. */
  readonly colorScheme?: ColorSchemePreference;
}

export const DEFAULT_VIEWPORTS: readonly ViewportSpec[] = [
  { name: "desktop-1440", width: 1440, height: 900, fontScale: 1 },
  { name: "split-1024", width: 1024, height: 900, fontScale: 1 },
  { name: "tablet-768", width: 768, height: 1024, fontScale: 1 },
  {
    name: "mobile-390",
    width: 390,
    height: 844,
    fontScale: 1,
    pointer: "coarse",
  },
  { name: "zoom200-1440", width: 1440, height: 900, fontScale: 2 },
];

export type NavigationWaitUntil =
  "load" | "domcontentloaded" | "networkidle" | "commit";

export interface InteractionProbeOptions {
  /** Run viewport resize survival probe (`state-survives-resize`). */
  readonly resize?: boolean;
  /** Run overlay open -> explore-without-commit -> Escape CloseRequest -> focus return probe. */
  readonly overlay?: boolean;
  /** Run real `Tab` scroll-reachability probe on overflowing scroll regions. */
  readonly scroll?: boolean;
  /** Also click safe non-navigation toggle buttons to check for label-swapping invokes (default: `false`). */
  readonly probeClicks?: boolean;
  /** Narrow viewport width used for `state-survives-resize` probing (default: `360`). */
  readonly narrowWidth?: number;
  /** Overlay trigger keys already probed in an earlier viewport of a multi-viewport sweep. */
  readonly seenOverlayTriggers?: readonly string[] | ReadonlySet<string>;
}

export interface PageAuditOptions extends EngineAuditOptions {
  /** Include `@design-axioms/interaction` static in-page audit pass (default: true). */
  readonly interaction?: boolean;
  /**
   * Run Layer 1b behavioral interaction probes (`collectProbes` from
   * `@design-axioms/interaction`: resize survival, overlay dismissal/focus
   * return, real `Tab` scroll-reachability).
   * - `auditPage()` defaults to `false` (strictly non-mutating on caller pages).
   * - `auditUrl()` and `axm-devtools audit <url>` default to `true` (running
   *   scroll-reachability + newly-visible overlay triggers per viewport, and
   *   `state-survives-resize` once per sweep).
   * Pass an `InteractionProbeOptions` object for fine-grained control.
   */
  readonly probe?: boolean | InteractionProbeOptions;
  /** Also click safe non-navigation toggle buttons when `probe` is enabled (default: `false`). */
  readonly probeClicks?: boolean;
  /** Run path-independence latch check by sweeping wide -> narrow -> target (default: false on single page, true in multi-viewport). */
  readonly checkLatch?: boolean;
  /** Font scale multiplier applied to `html` (default: 1). */
  readonly fontScale?: number;
  /** Emulate `@media (forced-colors: active)` for this pass and restore `"none"` afterward. */
  readonly forcedColors?: boolean;
  /** Emulate `@media (prefers-color-scheme: light | dark)` for this pass and restore the page's default afterward. */
  readonly colorScheme?: ColorSchemePreference;
}

export interface UrlAuditOptions extends Omit<PageAuditOptions, "fontScale"> {
  /**
   * Playwright navigation lifecycle event to wait for before running checks
   * (default: `"load"` so apps with live polling or SSE connections never hang
   * waiting for `"networkidle"`).
   */
  readonly waitUntil?: NavigationWaitUntil;
  /** Navigation timeout in milliseconds (default: 20000). */
  readonly navigationTimeoutMs?: number;
}

export interface PageAuditReport {
  readonly viewport: ViewportSpec;
  readonly engine: EngineAuditResult;
  readonly interactionFindingCount: number;
  readonly interactionProbes?: CollectProbesResult;
  readonly resizeObserverLoops: readonly string[];
  readonly findings: readonly DevtoolsFinding[];
  readonly checkStatuses: readonly CheckStatus[];
}

declare global {
  interface Window {
    __axmDevtools?: {
      runEngineAudit(
        doc?: Document,
        options?: EngineAuditOptions,
      ): EngineAuditResult;
      interactionAuditor?: unknown;
    };
    __axmLoadedAuditor?: unknown;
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
    // Evaluate via Playwright's protocol channel (attaching explicitly onto
    // `globalThis.__axmDevtools` because `page.evaluate(string)` runs in a local
    // scope where `var __axmDevtools = ...` does not bind to `window`). This
    // avoids injecting a `<script>` tag into the DOM and works cleanly under
    // strict `default-src 'self'` CSP headers without bypassing CSP.
    await page.evaluate(
      `(() => { ${engineBundleSource()}; globalThis.__axmDevtools = __axmDevtools; })()`,
    );
  }
}

async function exposeBundledInteractionAuditor(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (
      !window.__axmLoadedAuditor &&
      window.__axmDevtools?.interactionAuditor
    ) {
      window.__axmLoadedAuditor = window.__axmDevtools.interactionAuditor;
    }
  });
}

function layoutSignature(groups: readonly LayoutGroupSnapshot[]): string {
  return groups
    .map(
      (g) =>
        `${g.selector}|${g.kind}|${g.arrangement ?? ""}|${g.columns ?? ""}|${g.pairsLayout ?? ""}`,
    )
    .join("\n");
}

/**
 * Waits for web fonts, the expected viewport width, any finite responsive CSS
 * transitions triggered by the resize, and two consecutive stable animation
 * frames (with bounded fallbacks for rAF-throttled headless tabs or long
 * transitions) so ResizeObserver and layout updates settle without arbitrary
 * fixed sleeps.
 */
async function waitForLayoutSettled(
  page: Page,
  expectedWidth: number,
): Promise<void> {
  await page.evaluate(async (targetWidth: number) => {
    if (document.fonts && typeof document.fonts.ready?.then === "function") {
      await Promise.race([
        document.fonts.ready,
        new Promise<void>((r) => setTimeout(r, 1500)),
      ]);
    }

    const waitFrame = () =>
      new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 60);
        requestAnimationFrame(finish);
      });

    // Let the resize trigger any responsive CSS transitions before inspecting them.
    await waitFrame();

    if (typeof document.getAnimations === "function") {
      const finiteTransitions = document.getAnimations().filter((anim) => {
        if (
          typeof CSSTransition !== "undefined" &&
          !(anim instanceof CSSTransition)
        ) {
          return false;
        }
        const timing = anim.effect?.getComputedTiming();
        const endTime = timing?.endTime;
        return (
          typeof endTime === "number" && Number.isFinite(endTime) && endTime > 0
        );
      });
      if (finiteTransitions.length > 0) {
        await Promise.race([
          Promise.allSettled(finiteTransitions.map((a) => a.finished)),
          new Promise<void>((r) => setTimeout(r, 500)),
        ]);
      }
    }

    await new Promise<void>((resolve) => {
      let done = false;
      let stableFrames = 0;
      let lastSnapshot = "";
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(fallback);
        resolve();
      };
      const fallback = setTimeout(finish, 300);
      const readSnapshot = () => {
        const groups = Array.from(document.querySelectorAll("[data-axm]"))
          .map(
            (g) =>
              `${g.getAttribute("data-axm-arrangement") ?? ""}|${g.getAttribute("data-axm-columns") ?? ""}|${g.getAttribute("data-axm-pairs-layout") ?? ""}`,
          )
          .join(";");
        return `${window.innerWidth}x${window.innerHeight}|${document.documentElement.scrollWidth}|${document.documentElement.scrollHeight}|${groups}`;
      };
      const step = () => {
        if (done) return;
        const snap = readSnapshot();
        const widthReady = Math.abs(window.innerWidth - targetWidth) <= 1;
        if (widthReady && snap === lastSnapshot) {
          stableFrames++;
        } else {
          stableFrames = 0;
        }
        lastSnapshot = snap;
        if (stableFrames >= 2) {
          finish();
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }, expectedWidth);
}

/** Runs all configured checks on an already-navigated Playwright `Page`. */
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

  let coarseCdp: CDPSession | undefined;
  const emulateForcedColors = Boolean(
    options.forcedColors ?? viewport.forcedColors,
  );
  const emulateColorScheme = options.colorScheme ?? viewport.colorScheme;
  const applyViewport = async (
    width: number,
    height: number,
  ): Promise<void> => {
    await page.setViewportSize({ width, height });
    if (coarseCdp) {
      await coarseCdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: true,
      });
    }
  };

  try {
    if (emulateForcedColors || emulateColorScheme) {
      await page.emulateMedia({
        ...(emulateForcedColors ? { forcedColors: "active" } : {}),
        ...(emulateColorScheme ? { colorScheme: emulateColorScheme } : {}),
      });
    }
    if (viewport.pointer === "coarse") {
      try {
        coarseCdp = await page.context().newCDPSession(page);
        await coarseCdp.send("Emulation.setTouchEmulationEnabled", {
          enabled: true,
          maxTouchPoints: 5,
        });
        await coarseCdp.send("Emulation.setEmitTouchEventsForMouse", {
          enabled: true,
          configuration: "mobile",
        });
      } catch {
        // Non-Chromium engines do not expose CDP sessions; fall back gracefully.
        coarseCdp = undefined;
      }
    }

    await applyViewport(viewport.width, viewport.height);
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
    await waitForLayoutSettled(page, viewport.width);

    await ensureEngineInjected(page);

    const probeEnabled =
      options.interaction !== false &&
      options.probe !== false &&
      Boolean(options.probe || options.probeClicks);

    // Capture the clean target-width layout baseline BEFORE any behavioral
    // resize probing runs, so a permanent narrow-width layout latch cannot be
    // consumed before the path-independence check compares against baseline.
    let latchBaselineGroups: readonly LayoutGroupSnapshot[] | undefined;
    if (options.checkLatch && probeEnabled) {
      const preProbe = await page.evaluate(() =>
        window.__axmDevtools!.runEngineAudit(document, { interaction: false }),
      );
      latchBaselineGroups = preProbe.layoutGroups;
    }

    let interactionProbes: CollectProbesResult | undefined;
    let interactionObserved: ObservedRuntimeEvidence | undefined =
      options.interactionObserved;

    if (probeEnabled) {
      // Reuse the interaction auditor already bundled in `engine.iife.js` so
      // `collectProbes()` never injects a second `auditor.iife.js` bundle.
      await exposeBundledInteractionAuditor(page);
      const probeCfg: InteractionProbeOptions =
        typeof options.probe === "object" && options.probe !== null
          ? options.probe
          : {};
      const collectOpts: CollectProbesOptions = {
        root: "body",
        ...(probeCfg.resize !== undefined ? { resize: probeCfg.resize } : {}),
        ...(probeCfg.overlay !== undefined
          ? { overlay: probeCfg.overlay }
          : {}),
        ...(probeCfg.scroll !== undefined ? { scroll: probeCfg.scroll } : {}),
        probeClicks: probeCfg.probeClicks ?? options.probeClicks ?? false,
        ...(probeCfg.narrowWidth !== undefined
          ? { narrowWidth: probeCfg.narrowWidth }
          : {}),
        ...(probeCfg.seenOverlayTriggers !== undefined
          ? { seenOverlayTriggers: probeCfg.seenOverlayTriggers }
          : {}),
      };
      interactionProbes = await collectProbes(page, collectOpts);
      // Restore target viewport + coarse metrics if resize probing ran
      if (interactionProbes.resizeChecked) {
        await applyViewport(viewport.width, viewport.height);
        await waitForLayoutSettled(page, viewport.width);
      }
      interactionObserved = {
        ...(interactionObserved ?? {}),
        ...interactionProbes.observed,
      };
    }

    const engineOpts: EngineAuditOptions = {
      ...(options.interaction !== undefined
        ? { interaction: options.interaction }
        : {}),
      ...(interactionObserved !== undefined ? { interactionObserved } : {}),
      ...(options.experimental !== undefined
        ? { experimental: options.experimental }
        : {}),
    };
    const engine = await page.evaluate(
      (opts) => window.__axmDevtools!.runEngineAudit(document, opts),
      engineOpts,
    );

    const findings: DevtoolsFinding[] = [...engine.findings];
    const checkStatuses: CheckStatus[] = [...engine.checkStatuses];

    if (options.interaction === false) {
      checkStatuses.push({
        check: "interaction-probes",
        status: "skipped",
        reason: "Interaction audit disabled (`interaction: false`).",
      });
    } else if (interactionProbes) {
      const ranResize = interactionProbes.resizeChecked;
      const ranOverlay = interactionProbes.overlayProbed;
      const ranScroll = interactionProbes.scrollRegionsProbed > 0;
      checkStatuses.push({
        check: "interaction-probes",
        status: "complete",
        ...(ranResize || ranOverlay || ranScroll
          ? {}
          : { reason: interactionProbes.overlayNote }),
      });
    } else {
      checkStatuses.push({
        check: "interaction-probes",
        status: "skipped",
        reason:
          "Layer 1b behavioral probes disabled (pass `probe: true` or use `auditUrl()` to run Tab/Escape/resize probes).",
      });
    }

    // Check 4: Path-independence latch detection (widen -> return to target and compare decisions)
    const baselineGroups = latchBaselineGroups ?? engine.layoutGroups;
    if (options.checkLatch && baselineGroups.length > 0) {
      const baselineSig = layoutSignature(baselineGroups);
      const probeWidth = viewport.width >= 1000 ? 390 : 1440;
      await applyViewport(probeWidth, viewport.height);
      await waitForLayoutSettled(page, probeWidth);
      await applyViewport(viewport.width, viewport.height);
      await waitForLayoutSettled(page, viewport.width);
      const afterSweep = await page.evaluate(() =>
        window.__axmDevtools!.runEngineAudit(document, { interaction: false }),
      );
      if (layoutSignature(afterSweep.layoutGroups) !== baselineSig) {
        findings.push({
          schemaVersion: 1,
          check: "layout-latch",
          rule: "layout.path-independence-latch",
          severity: "error",
          confidence: "confirmed",
          selector: "body",
          message: `Path-dependent layout latch detected after sweeping ${viewport.width}px -> ${probeWidth}px -> ${viewport.width}px. Remove width-history-dependent overrides and let @design-axioms/layout measure children purely from the current slot width.`,
          evidence: {
            before: baselineGroups.map((g) => ({
              selector: g.selector,
              arrangement: g.arrangement,
              columns: g.columns,
              pairsLayout: g.pairsLayout,
            })),
            after: afterSweep.layoutGroups.map((g) => ({
              selector: g.selector,
              arrangement: g.arrangement,
              columns: g.columns,
              pairsLayout: g.pairsLayout,
            })),
          },
        });
      }
      checkStatuses.push({ check: "layout-latch", status: "complete" });
    } else if (options.checkLatch) {
      checkStatuses.push({
        check: "layout-latch",
        status: "skipped",
        reason: "No visible [data-axm] groups on page.",
      });
    }

    for (const msg of loops) {
      findings.push({
        schemaVersion: 1,
        check: "resize-observer-loop",
        rule: "layout.resize-observer-loop",
        severity: "error",
        confidence: "confirmed",
        selector: "window",
        message: `ResizeObserver loop error: ${msg}`,
      });
    }
    checkStatuses.push({ check: "resize-observer-loop", status: "complete" });

    const interactionFindingCount = findings.filter(
      (f) => f.check === "interaction" && f.severity !== "info",
    ).length;

    return {
      viewport,
      engine,
      interactionFindingCount,
      ...(interactionProbes ? { interactionProbes } : {}),
      resizeObserverLoops: loops,
      findings,
      checkStatuses,
    };
  } finally {
    if (emulateForcedColors || emulateColorScheme) {
      await page
        .emulateMedia({
          ...(emulateForcedColors ? { forcedColors: "none" } : {}),
          ...(emulateColorScheme ? { colorScheme: null } : {}),
        })
        .catch(() => {});
    }
    if (coarseCdp) {
      try {
        await coarseCdp.send("Emulation.clearDeviceMetricsOverride");
        await coarseCdp.send("Emulation.setTouchEmulationEnabled", {
          enabled: false,
        });
        await coarseCdp.send("Emulation.setEmitTouchEventsForMouse", {
          enabled: false,
        });
      } catch {
        // Ignore cleanup errors if the page or context already closed.
      }
      await coarseCdp.detach().catch(() => {});
      // `clearDeviceMetricsOverride` resets Chromium's viewport back to
      // Playwright's pre-coarse size, and `page.setViewportSize` short-circuits
      // when its cached size already equals `viewport`. Nudge width by 1px and
      // restore so Chromium commits the audited viewport dimensions.
      try {
        await page.setViewportSize({
          width: viewport.width + 1,
          height: viewport.height,
        });
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
      } catch {
        // Ignore cleanup errors if the page or context already closed.
      }
    }
    page.off("pageerror", onError);
  }
}

/** Runs a full multi-viewport + 200% zoom audit on `url` and verifies 200% font scaling delta. */
export async function auditUrl(
  page: Page,
  url: string,
  viewports: readonly ViewportSpec[] = DEFAULT_VIEWPORTS,
  options: UrlAuditOptions = {},
): Promise<{
  readonly url: string;
  readonly reports: readonly PageAuditReport[];
  readonly zoomDeltaFindings: readonly DevtoolsFinding[];
}> {
  const {
    waitUntil = "load",
    navigationTimeoutMs = 20000,
    ...pageOpts
  } = options;

  // Apply URL-level media emulation BEFORE navigation so pages that sample
  // `matchMedia('(prefers-color-scheme: dark)')` or `(forced-colors: active)`
  // once during initial boot observe the requested regime.
  const urlColorScheme = pageOpts.colorScheme;
  const urlForcedColors = Boolean(pageOpts.forcedColors);
  if (urlColorScheme || urlForcedColors) {
    await page.emulateMedia({
      ...(urlColorScheme ? { colorScheme: urlColorScheme } : {}),
      ...(urlForcedColors ? { forcedColors: "active" } : {}),
    });
  }

  try {
    await page.goto(url, { waitUntil, timeout: navigationTimeoutMs });
    const reports: PageAuditReport[] = [];
    const defaultProbeEnabled =
      pageOpts.interaction !== false &&
      (pageOpts.probe === undefined ? true : Boolean(pageOpts.probe));
    const baseProbeCfg: InteractionProbeOptions =
      typeof pageOpts.probe === "object" && pageOpts.probe !== null
        ? pageOpts.probe
        : {};
    const seenOverlayTriggers = new Set<string>(
      baseProbeCfg.seenOverlayTriggers ?? [],
    );
    let resizeProbed = false;

    for (const vp of viewports) {
      let vpProbe: boolean | InteractionProbeOptions = false;
      if (defaultProbeEnabled) {
        const shouldResize =
          baseProbeCfg.resize !== undefined
            ? baseProbeCfg.resize && !resizeProbed
            : !resizeProbed && (vp.fontScale ?? 1) === 1;
        const shouldProbeClicks =
          baseProbeCfg.probeClicks ?? pageOpts.probeClicks ?? false;
        vpProbe = {
          ...baseProbeCfg,
          resize: shouldResize,
          overlay: baseProbeCfg.overlay ?? true,
          scroll: baseProbeCfg.scroll ?? true,
          probeClicks: shouldProbeClicks,
          seenOverlayTriggers,
        };
      }

      const report = await auditPage(page, vp, {
        ...pageOpts,
        probe: vpProbe,
        checkLatch: pageOpts.checkLatch ?? (vp.fontScale ?? 1) === 1,
      });
      if (report.interactionProbes?.resizeChecked) {
        resizeProbed = true;
      }
      if (report.interactionProbes?.overlayTriggerKey) {
        seenOverlayTriggers.add(report.interactionProbes.overlayTriggerKey);
      }
      reports.push(report);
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
          schemaVersion: 1,
          check: "zoom-readiness",
          rule: "zoom-readiness.scale-delta",
          severity: "error",
          confidence: "confirmed",
          selector: "body",
          message: `200% root font-size probe scaled body font only ${ratio.toFixed(2)}x (${base.engine.zoomReadiness.bodyFontSizePx}px -> ${zoomed.engine.zoomReadiness.bodyFontSizePx}px). Replace fixed px font sizes on html/body/prose with rem so root font scaling propagates.`,
          evidence: {
            baseBodyPx: base.engine.zoomReadiness.bodyFontSizePx,
            zoomedBodyPx: zoomed.engine.zoomReadiness.bodyFontSizePx,
            ratio,
          },
        });
      }
    }

    return { url, reports, zoomDeltaFindings };
  } finally {
    if (urlColorScheme || urlForcedColors) {
      await page
        .emulateMedia({
          ...(urlColorScheme ? { colorScheme: null } : {}),
          ...(urlForcedColors ? { forcedColors: "none" } : {}),
        })
        .catch(() => {});
    }
  }
}
