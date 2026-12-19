/**
 * Nightly experimental check: Optical grouping collapse (`optical-grouping.collapse`).
 *
 * Measures actual ink-to-ink vertical distance (via `Range.getBoundingClientRect()`
 * on text leaves tightened by font half-leading) versus CSS box `row-gap` to
 * detect when invisible hit-target/leading air inside interactive rows swamps
 * inner-vs-outer Gestalt contrast (`opticalGapOut / opticalGapIn < 1.5`) without
 * a Forced-Colors-safe non-proximity cue (indent step, guide rail, enclosure,
 * or divider).
 *
 * Covers both `[data-axm="Stack"]` groups and plain vertical CSS flex/grid
 * stacks containing interactive rows (such as navigation sidebars built with
 * the 2-edge dense-tree recipe).
 *
 * @experimental AXM_DEVTOOLS_OPTICAL_GROUPING
 */
import {
  attachElementRef,
  describeElement,
  isElementVisible,
  type DevtoolsFinding,
} from "../types.ts";

export interface OpticalGroupingEvidence extends Record<string, unknown> {
  readonly boxGapInPx: number;
  readonly boxGapOutPx: number;
  readonly hitAirInPx: number;
  readonly opticalGapInPx: number;
  readonly opticalGapOutPx: number;
  readonly opticalRatio: number;
  readonly threshold: number;
}

export type OpticalGroupingFinding = DevtoolsFinding<OpticalGroupingEvidence>;

export interface OpticalGroupingOptions {
  /** Minimum optical ink-to-ink ratio between outer and inner groups (default: 1.5). */
  readonly minRatio?: number;
  /** Minimum invisible hit/leading air (px) before flagging collapse (default: 8). */
  readonly minHitAirPx?: number;
}

function visibleChildren(el: Element): Element[] {
  return Array.from(el.children).filter((c) => {
    const s = getComputedStyle(c);
    return isElementVisible(c, s);
  });
}

function isVerticalBlockList(el: Element): boolean {
  if (el.tagName === "AXM-DEVTOOLS") return false;
  if (el.getAttribute("data-axm")?.toLowerCase() === "stack") return true;
  const s = getComputedStyle(el);
  if (
    (s.display === "flex" || s.display === "inline-flex") &&
    s.flexDirection.startsWith("column")
  ) {
    return true;
  }
  if (s.display === "grid" || s.display === "inline-grid") {
    const cols = s.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
    return cols.length <= 1;
  }
  return false;
}

function containsInteractiveRow(el: Element): boolean {
  if (
    el.matches(
      "a, button, summary, input, select, [role='button'], [role='link']",
    )
  ) {
    return true;
  }
  return Boolean(
    el.querySelector(
      "a, button, summary, input, select, [role='button'], [role='link']",
    ),
  );
}

/** Measures the approximate vertical ink bounds (top & bottom) and left ink edge of visible text leaves. */
function inkBounds(
  el: Element,
): { top: number; bottom: number; left: number } | null {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let top = Infinity;
  let bottom = -Infinity;
  let left = Infinity;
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
          if (rect.height > 0 && rect.width > 0) {
            const fs = Number.parseFloat(s.fontSize) || 14;
            const lh = Number.parseFloat(s.lineHeight) || rect.height;
            const halfLeading = Math.max(0, (lh - fs) / 2);
            top = Math.min(top, rect.top + halfLeading);
            bottom = Math.max(bottom, rect.bottom - halfLeading);
            left = Math.min(left, rect.left);
          }
        }
      }
    }
    node = walker.nextNode();
  }

  if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
    const r = el.getBoundingClientRect();
    return r.height > 0 ? { top: r.top, bottom: r.bottom, left: r.left } : null;
  }
  return { top, bottom, left };
}

function isPaintedColor(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "transparent") return false;
  const rgba = normalized.match(
    /^rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/,
  );
  if (rgba && rgba[1] !== undefined) {
    const alpha = rgba[1].endsWith("%")
      ? Number.parseFloat(rgba[1]) / 100
      : Number.parseFloat(rgba[1]);
    return alpha > 0;
  }
  return true;
}

function hasPaintedRailPseudo(el: Element): boolean {
  const before = getComputedStyle(el, "::before");
  if (
    before.content === "none" ||
    before.content === "" ||
    before.display === "none" ||
    before.visibility === "hidden" ||
    Number.parseFloat(before.opacity) === 0
  ) {
    return false;
  }
  const width = Number.parseFloat(before.width) || 0;
  const height = Number.parseFloat(before.height) || 0;
  if (width < 1 || height < 12) return false;
  const hasBg =
    isPaintedColor(before.backgroundColor) ||
    (before.backgroundImage !== "none" && before.backgroundImage !== "");
  const hasBorder =
    ((Number.parseFloat(before.borderInlineStartWidth) || 0) >= 1 &&
      before.borderInlineStartStyle !== "none" &&
      isPaintedColor(before.borderInlineStartColor)) ||
    ((Number.parseFloat(before.borderTopWidth) || 0) >= 1 &&
      before.borderTopStyle !== "none" &&
      isPaintedColor(before.borderTopColor));
  return hasBg || hasBorder;
}

function hasNonProximityCue(
  el: Element,
  firstInkLeft: number,
  secondInkLeft: number,
): boolean {
  if (
    el.hasAttribute("data-axm-enclosure") ||
    el.getAttribute("data-axm-divider") === "rows"
  ) {
    return true;
  }
  // Strict 2-edge indent step (>= 8px) between parent row and child row provides
  // a structural alignment cue that intentionally replaces vertical whitespace.
  if (Math.abs(secondInkLeft - firstInkLeft) >= 8) {
    return true;
  }
  const s = getComputedStyle(el);
  if (
    ((Number.parseFloat(s.borderInlineStartWidth) || 0) >= 1 &&
      s.borderInlineStartStyle !== "none" &&
      isPaintedColor(s.borderInlineStartColor)) ||
    ((Number.parseFloat(s.borderTopWidth) || 0) >= 1 &&
      s.borderTopStyle !== "none" &&
      isPaintedColor(s.borderTopColor))
  ) {
    return true;
  }
  // Check for a painted `::before` guide rail (e.g. dense-tree recipe).
  return hasPaintedRailPseudo(el);
}

/**
 * Audits nested vertical interactive groups for invisible hit-box air collapsing
 * optical Gestalt grouping below `minRatio` (default `1.5x`).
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

  const candidates = Array.from(doc.body.querySelectorAll("*")).filter(
    (el) => isVerticalBlockList(el) && isElementVisible(el),
  );

  for (const inner of candidates) {
    const innerItems = visibleChildren(inner);
    if (innerItems.length < 2) continue;
    const first = innerItems[0];
    const second = innerItems[1];
    const last = innerItems[innerItems.length - 1];
    if (!first || !second || !last) continue;
    // Only evaluate dense interactive row groups (skip general prose/card layouts).
    if (!containsInteractiveRow(first) || !containsInteractiveRow(second)) {
      continue;
    }

    // Find next visible sibling of `inner` to measure outer group separation.
    const parent = inner.parentElement;
    if (!parent || !isVerticalBlockList(parent)) continue;
    const siblings = visibleChildren(parent);
    const idx = siblings.indexOf(inner);
    const nextSibling = idx >= 0 ? siblings[idx + 1] : undefined;
    if (!nextSibling) continue;

    const firstInk = inkBounds(first);
    const secondInk = inkBounds(second);
    const lastInk = inkBounds(last);
    const nextInk = inkBounds(nextSibling);
    if (!firstInk || !secondInk || !lastInk || !nextInk) continue;

    if (hasNonProximityCue(inner, firstInk.left, secondInk.left)) continue;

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
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "optical-grouping",
            rule: "optical-grouping.collapse",
            feature: "AXM_DEVTOOLS_OPTICAL_GROUPING",
            severity: "warning",
            confidence: "observed",
            selector: describeElement(inner),
            message: `Optical ink gap inside ${describeElement(inner)} is ${Math.round(opticalGapInPx)}px (${Math.round(boxGapInPx)}px box gap + ${Math.round(hitAirInPx)}px hit/leading air) vs. ${Math.round(opticalGapOutPx)}px to next sibling (ratio ${opticalRatio.toFixed(2)}x < ${minRatio}x) with no non-proximity cue.`,
            evidence: {
              boxGapInPx: Number(boxGapInPx.toFixed(1)),
              boxGapOutPx: Number(boxGapOutPx.toFixed(1)),
              hitAirInPx: Number(hitAirInPx.toFixed(1)),
              opticalGapInPx: Number(opticalGapInPx.toFixed(1)),
              opticalGapOutPx: Number(opticalGapOutPx.toFixed(1)),
              opticalRatio: Number(opticalRatio.toFixed(2)),
              threshold: minRatio,
            },
          },
          inner,
        ),
      );
    }
  }

  return findings;
}
