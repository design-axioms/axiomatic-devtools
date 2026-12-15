/**
 * Nightly experimental check: Sticky header viewport-share & `scroll-padding-top` audit.
 *
 * @experimental AXM_DEVTOOLS_STICKY_VIEWPORT
 */
import { describeElement } from "../engine.ts";

export interface StickyViewportFinding {
  readonly schemaVersion: 1;
  readonly check: "sticky-viewport";
  readonly rule: "sticky-viewport.share" | "sticky-viewport.scroll-padding";
  readonly feature: "AXM_DEVTOOLS_STICKY_VIEWPORT";
  readonly severity: "warning" | "error";
  readonly confidence: "observed" | "confirmed";
  readonly selector: string;
  readonly summary: string;
  readonly evidence: {
    readonly stickyHeightPx: number;
    readonly viewportHeightPx: number;
    readonly viewportShare: number;
    readonly scrollPaddingTopPx: number;
  };
}

export interface StickyViewportOptions {
  /** Experimental default threshold for sticky chrome height / viewport height (default: 0.25). */
  readonly maxViewportShare?: number;
}

/**
 * Audits visible `position: sticky` / `position: fixed` top headers for:
 *   1. Excessive viewport height share (`stickyHeight / viewportHeight > maxViewportShare`)
 *   2. Missing or insufficient `scroll-padding-top` on `html` relative to sticky height
 *
 * @experimental AXM_DEVTOOLS_STICKY_VIEWPORT
 */
export function checkStickyViewport(
  doc: Document = document,
  options: StickyViewportOptions = {},
): StickyViewportFinding[] {
  const maxShare = options.maxViewportShare ?? 0.25;
  const viewportHeight = doc.documentElement.clientHeight;
  if (viewportHeight <= 0) return [];

  const scrollPaddingTopPx =
    Number.parseFloat(getComputedStyle(doc.documentElement).scrollPaddingTop) ||
    0;
  const findings: StickyViewportFinding[] = [];

  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    if (el.tagName === "AXM-DEVTOOLS") continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (style.position !== "sticky" && style.position !== "fixed") continue;
    const rect = el.getBoundingClientRect();
    // Only inspect top-anchored chrome bars spanning most of the viewport width
    if (rect.height <= 0 || rect.top > 32) continue;
    if (rect.width < doc.documentElement.clientWidth * 0.5) continue;

    const share = rect.height / viewportHeight;
    const evidence = {
      stickyHeightPx: Math.round(rect.height),
      viewportHeightPx: viewportHeight,
      viewportShare: Number(share.toFixed(3)),
      scrollPaddingTopPx: Math.round(scrollPaddingTopPx),
    };

    if (share > maxShare) {
      findings.push({
        schemaVersion: 1,
        check: "sticky-viewport",
        rule: "sticky-viewport.share",
        feature: "AXM_DEVTOOLS_STICKY_VIEWPORT",
        severity: share > 0.35 ? "error" : "warning",
        confidence: "confirmed",
        selector: describeElement(el),
        summary: `Sticky header consumes ${Math.round(share * 100)}% (${Math.round(rect.height)}px / ${viewportHeight}px) of the viewport height.`,
        evidence,
      });
    }

    if (scrollPaddingTopPx + 2 < rect.height) {
      findings.push({
        schemaVersion: 1,
        check: "sticky-viewport",
        rule: "sticky-viewport.scroll-padding",
        feature: "AXM_DEVTOOLS_STICKY_VIEWPORT",
        severity: "warning",
        confidence: "observed",
        selector: describeElement(el),
        summary: `Sticky header is ${Math.round(rect.height)}px tall, exceeding html scroll-padding-top (${Math.round(scrollPaddingTopPx)}px); anchored headings may land under it.`,
        evidence,
      });
    }
  }

  return findings;
}
