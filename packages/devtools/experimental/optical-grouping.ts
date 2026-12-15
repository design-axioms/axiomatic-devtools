/**
 * Nightly experimental check: Optical grouping collapse (`optical-grouping-collapse`).
 *
 * Measures actual ink-to-ink vertical distance (via `Range.getBoundingClientRect()`
 * on text leaves tightened by font half-leading) versus CSS box `row-gap` to
 * detect when invisible hit-target/leading air inside interactive rows swamps
 * inner-vs-outer Gestalt contrast (`opticalGapOut / opticalGapIn < 1.5`) without
 * a Forced-Colors-safe non-proximity cue (guide rail, enclosure, or divider).
 *
 * @experimental AXM_DEVTOOLS_OPTICAL_GROUPING
 */
import { describeElement } from "../engine.ts";

export interface OpticalGroupingFinding {
  readonly schemaVersion: 1;
  readonly check: "optical-grouping";
  readonly rule: "optical-grouping.collapse";
  readonly feature: "AXM_DEVTOOLS_OPTICAL_GROUPING";
  readonly severity: "warning";
  readonly confidence: "observed";
  readonly selector: string;
  readonly summary: string;
  readonly evidence: {
    readonly boxGapInPx: number;
    readonly boxGapOutPx: number;
    readonly hitAirInPx: number;
    readonly opticalGapInPx: number;
    readonly opticalGapOutPx: number;
    readonly opticalRatio: number;
    readonly threshold: number;
  };
}

export interface OpticalGroupingOptions {
  /** Minimum optical ink-to-ink ratio between outer and inner groups (default: 1.5). */
  readonly minRatio?: number;
  /** Minimum invisible hit/leading air (px) before flagging collapse (default: 8). */
  readonly minHitAirPx?: number;
}

function visibleChildren(el: Element): Element[] {
  return Array.from(el.children).filter((c) => {
    if (c.hasAttribute("data-axm-mechanical") || c.hasAttribute("hidden")) {
      return false;
    }
    const s = getComputedStyle(c);
    if (s.display === "none" || s.visibility === "hidden") return false;
    const r = c.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

/** Measures the approximate vertical ink bounds (top & bottom) of an element's visible text/SVG leaves. */
function inkBounds(el: Element): { top: number; bottom: number } | null {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let top = Infinity;
  let bottom = -Infinity;
  const range = doc.createRange();

  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.trim().length > 0) {
      const parent = node.parentElement;
      if (parent) {
        const s = getComputedStyle(parent);
        if (s.display !== "none" && s.visibility !== "hidden") {
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          if (rect.height > 0) {
            const fs = Number.parseFloat(s.fontSize) || 14;
            const lh = Number.parseFloat(s.lineHeight) || rect.height;
            const halfLeading = Math.max(0, (lh - fs) / 2);
            top = Math.min(top, rect.top + halfLeading);
            bottom = Math.max(bottom, rect.bottom - halfLeading);
          }
        }
      }
    }
    node = walker.nextNode();
  }

  if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
    const r = el.getBoundingClientRect();
    return r.height > 0 ? { top: r.top, bottom: r.bottom } : null;
  }
  return { top, bottom };
}

function hasNonProximityCue(el: Element): boolean {
  if (
    el.hasAttribute("data-axm-enclosure") ||
    el.getAttribute("data-axm-guide") === "rail" ||
    el.getAttribute("data-axm-divider") === "rows"
  ) {
    return true;
  }
  const s = getComputedStyle(el);
  if (
    (Number.parseFloat(s.borderInlineStartWidth) || 0) >= 1 &&
    s.borderInlineStartStyle !== "none"
  ) {
    return true;
  }
  return false;
}

/**
 * Audits nested block-axis groups for invisible hit-box air collapsing optical
 * Gestalt grouping below `minRatio` (default `1.5x`).
 *
 * @experimental AXM_DEVTOOLS_OPTICAL_GROUPING
 */
export function checkOpticalGrouping(
  doc: Document = document,
  options: OpticalGroupingOptions = {},
): OpticalGroupingFinding[] {
  const minRatio = options.minRatio ?? 1.5;
  const minHitAirPx = options.minHitAirPx ?? 8;
  const findings: OpticalGroupingFinding[] = [];

  const innerGroups = Array.from(
    doc.body.querySelectorAll('[data-axm="Stack" i], [data-axm="RowList" i]'),
  );

  for (const inner of innerGroups) {
    if (hasNonProximityCue(inner)) continue;
    const innerItems = visibleChildren(inner);
    if (innerItems.length < 2) continue;

    // Find next visible sibling of `inner` to measure outer group separation.
    const parent = inner.parentElement;
    if (!parent) continue;
    const siblings = visibleChildren(parent);
    const idx = siblings.indexOf(inner);
    const nextSibling = idx >= 0 ? siblings[idx + 1] : undefined;
    if (!nextSibling) continue;

    const first = innerItems[0];
    const second = innerItems[1];
    const last = innerItems[innerItems.length - 1];

    const firstInk = inkBounds(first);
    const secondInk = inkBounds(second);
    const lastInk = inkBounds(last);
    const nextInk = inkBounds(nextSibling);
    if (!firstInk || !secondInk || !lastInk || !nextInk) continue;

    const boxGapInPx =
      second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
    const boxGapOutPx =
      nextSibling.getBoundingClientRect().top -
      inner.getBoundingClientRect().bottom;

    const opticalGapInPx = secondInk.top - firstInk.bottom;
    const opticalGapOutPx = nextInk.top - lastInk.bottom;
    const hitAirInPx = opticalGapInPx - boxGapInPx;

    if (opticalGapInPx <= 0 || opticalGapOutPx <= 0) continue;
    const opticalRatio = opticalGapOutPx / opticalGapInPx;

    if (
      hitAirInPx > boxGapInPx &&
      hitAirInPx >= minHitAirPx &&
      opticalRatio < minRatio
    ) {
      findings.push({
        schemaVersion: 1,
        check: "optical-grouping",
        rule: "optical-grouping.collapse",
        feature: "AXM_DEVTOOLS_OPTICAL_GROUPING",
        severity: "warning",
        confidence: "observed",
        selector: describeElement(inner),
        summary: `Optical ink gap inside ${describeElement(inner)} is ${Math.round(opticalGapInPx)}px (${Math.round(boxGapInPx)}px box gap + ${Math.round(hitAirInPx)}px hit/leading air) vs. ${Math.round(opticalGapOutPx)}px to next sibling (ratio ${opticalRatio.toFixed(2)}x < ${minRatio}x) with no non-proximity cue.`,
        evidence: {
          boxGapInPx: Number(boxGapInPx.toFixed(1)),
          boxGapOutPx: Number(boxGapOutPx.toFixed(1)),
          hitAirInPx: Number(hitAirInPx.toFixed(1)),
          opticalGapInPx: Number(opticalGapInPx.toFixed(1)),
          opticalGapOutPx: Number(opticalGapOutPx.toFixed(1)),
          opticalRatio: Number(opticalRatio.toFixed(2)),
          threshold: minRatio,
        },
      });
    }
  }

  return findings;
}
