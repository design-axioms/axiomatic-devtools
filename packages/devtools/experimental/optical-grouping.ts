/**
 * Nightly experimental check: Optical grouping collapse (`optical-grouping.collapse`).
 *
 * Measures actual ink-to-ink vertical distance (via `Range.getBoundingClientRect()`
 * on text leaves tightened by font half-leading) versus CSS box gap to detect
 * when invisible hit-target/leading air inside interactive rows swamps
 * inner-vs-outer Gestalt contrast (`opticalGapOut / opticalGapIn < 1.5`) without
 * a Forced-Colors-safe non-proximity cue (indent step, guide rail, enclosure,
 * or divider).
 *
 * Covers `[data-axm="Stack"]`, vertical CSS flex/grid stacks, and standard
 * vertical block/list flows (`<ul>`, `<ol>`, `<details>`, `<section>`, `<div>`),
 * including wrapped disclosure/section groups (`<li><details><ul/></details></li>`,
 * `<section><header/><ul/></section>`).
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

const INTERACTIVE_SELECTOR =
  "a, button, summary, input, select, [role='button'], [role='link']";
const REGION_TAGS = new Set([
  "MAIN",
  "SECTION",
  "ARTICLE",
  "ASIDE",
  "NAV",
  "HEADER",
  "FOOTER",
  "FORM",
]);
const MAX_DENSE_ROW_HEIGHT_PX = 120;
const MAX_WRAPPER_CLIMB = 4;

function visibleChildren(el: Element): Element[] {
  return Array.from(el.children).filter((c) => {
    const s = getComputedStyle(c);
    return isElementVisible(c, s);
  });
}

function areVerticallyStacked(a: Element, b: Element): boolean {
  const ra = a.getBoundingClientRect();
  const rb = b.getBoundingClientRect();
  if (ra.height <= 0 || rb.height <= 0 || ra.width <= 0 || rb.width <= 0) {
    return false;
  }
  // `b` must sit below `a` (allowing 2px subpixel/border overlap) and overlap horizontally.
  if (rb.top < ra.bottom - 2) return false;
  const overlapLeft = Math.max(ra.left, rb.left);
  const overlapRight = Math.min(ra.right, rb.right);
  return overlapRight - overlapLeft > 0;
}

function isVerticalFlowContainer(el: Element): boolean {
  if (el.tagName === "AXM-DEVTOOLS") return false;
  if (el.getAttribute("data-axm")?.toLowerCase() === "stack") return true;
  const s = getComputedStyle(el);
  if (s.display === "none" || s.display === "contents") return false;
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
  return (
    s.display === "block" ||
    s.display === "flow-root" ||
    s.display === "list-item"
  );
}

function isDenseInteractiveRow(el: Element): boolean {
  if (REGION_TAGS.has(el.tagName)) return false;
  const r = el.getBoundingClientRect();
  if (r.height <= 0 || r.height > MAX_DENSE_ROW_HEIGHT_PX) return false;
  if (el.matches(INTERACTIVE_SELECTOR)) {
    return true;
  }
  return Boolean(el.querySelector(INTERACTIVE_SELECTOR));
}

/**
 * Measures vertical and inline-start ink bounds of visible text leaves.
 *
 * `Range.getBoundingClientRect()` on a `Text` node already returns tight
 * glyph/em-box bounds excluding CSS `line-height` half-leading, so we use
 * the range rect directly without subtracting half-leading a second time.
 */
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
            top = Math.min(top, rect.top);
            bottom = Math.max(bottom, rect.bottom);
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

function hasPaintedBorder(
  s: CSSStyleDeclaration,
  edge: "inline-start" | "top" | "bottom",
): boolean {
  if (edge === "inline-start") {
    return (
      (Number.parseFloat(s.borderInlineStartWidth) || 0) >= 1 &&
      s.borderInlineStartStyle !== "none" &&
      isPaintedColor(s.borderInlineStartColor)
    );
  }
  if (edge === "top") {
    return (
      (Number.parseFloat(s.borderTopWidth) || 0) >= 1 &&
      s.borderTopStyle !== "none" &&
      isPaintedColor(s.borderTopColor)
    );
  }
  return (
    (Number.parseFloat(s.borderBottomWidth) || 0) >= 1 &&
    s.borderBottomStyle !== "none" &&
    isPaintedColor(s.borderBottomColor)
  );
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
    hasPaintedBorder(before, "inline-start") || hasPaintedBorder(before, "top");
  return hasBg || hasBorder;
}

interface OuterGroupMatch {
  readonly outerGroup: Element;
  readonly nextSibling: Element;
  readonly wrapperHeading?: Element | undefined;
  readonly wrapperChain: Element[];
}

/**
 * Finds the next vertically stacked outer group sibling for `inner`, climbing up
 * to `MAX_WRAPPER_CLIMB` structural wrappers (such as
 * `<li><details><summary/><ul/></details></li>` or `<section><header/><ul/></section>`),
 * passing transparently through `display: contents` boxes.
 */
function findOuterGroupSibling(inner: Element): OuterGroupMatch | null {
  let current: Element = inner;
  let lastBox: Element = inner;
  let wrapperHeading: Element | undefined;
  const wrapperChain: Element[] = [inner];
  let climbed = 0;

  while (climbed <= MAX_WRAPPER_CLIMB) {
    const parent = current.parentElement;
    if (!parent || parent === inner.ownerDocument.body) return null;
    const parentStyle = getComputedStyle(parent);

    // Pass transparently through `display: contents` wrappers (e.g. `<details style="display:contents">`).
    if (parentStyle.display === "contents") {
      const siblings = Array.from(parent.children).filter(
        (c) => getComputedStyle(c).display !== "none",
      );
      const idx = siblings.indexOf(current);
      if (!wrapperHeading && idx > 0 && siblings[0]) {
        const headingRect = siblings[0].getBoundingClientRect();
        if (headingRect.height > 0 && headingRect.width > 0) {
          wrapperHeading = siblings[0];
        }
      }
      current = parent;
      wrapperChain.push(parent);
      continue;
    }

    const siblings = Array.from(parent.children).filter((c) => {
      const s = getComputedStyle(c);
      return s.display === "contents" || isElementVisible(c, s);
    });
    const idx = siblings.indexOf(current);
    if (idx < 0) return null;

    const nextSibling = siblings[idx + 1];
    if (nextSibling) {
      if (!isVerticalFlowContainer(parent)) return null;
      const compareBox =
        getComputedStyle(current).display === "contents" ? lastBox : current;
      if (!areVerticallyStacked(compareBox, nextSibling)) return null;
      return {
        outerGroup: compareBox,
        nextSibling,
        wrapperHeading,
        wrapperChain,
      };
    }

    // `current` is the trailing child of `parent`. Allow climbing through a
    // vertical wrapper OR a branch wrapper (e.g. a 2-col grid `li.tree-branch`
    // whose chevron + label sit above the trailing full-width nested list).
    const parentRect = parent.getBoundingClientRect();
    const boxRect = lastBox.getBoundingClientRect();
    const isTrailingInWrapper =
      isVerticalFlowContainer(parent) ||
      (parentRect.height > 0 &&
        Math.abs(parentRect.bottom - boxRect.bottom) <= 2 &&
        boxRect.top >= parentRect.top);
    if (!isTrailingInWrapper) return null;

    if (!wrapperHeading && idx > 0) {
      const prevVisible = siblings.slice(0, idx).find((el) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.width > 0;
      });
      if (prevVisible) wrapperHeading = prevVisible;
    }

    current = parent;
    lastBox = parent;
    wrapperChain.push(parent);
    climbed++;
  }

  return null;
}

function hasNonProximityCue(
  firstItem: Element,
  secondItem: Element,
  match: OuterGroupMatch,
  firstInkLeft: number,
  secondInkLeft: number,
  nextInkLeft: number,
): boolean {
  for (const el of match.wrapperChain) {
    if (
      el.hasAttribute("data-axm-enclosure") ||
      el.getAttribute("data-axm-divider") === "rows"
    ) {
      return true;
    }
    const s = getComputedStyle(el);
    if (
      hasPaintedBorder(s, "inline-start") ||
      hasPaintedBorder(s, "top") ||
      hasPaintedBorder(s, "bottom")
    ) {
      return true;
    }
    if (hasPaintedRailPseudo(el)) {
      return true;
    }
  }

  // Row dividers between items inside `inner` (`li + li { border-top }` or
  // `li:not(:last-child) { border-bottom }`) or a top divider on `nextSibling`
  // provide an explicit Forced-Colors-safe separation cue.
  if (
    hasPaintedBorder(getComputedStyle(firstItem), "bottom") ||
    hasPaintedBorder(getComputedStyle(secondItem), "top") ||
    hasPaintedBorder(getComputedStyle(match.nextSibling), "top")
  ) {
    return true;
  }

  // Strict 2-edge indent step (>= 8px) between parent row and child row inside `inner`.
  if (Math.abs(secondInkLeft - firstInkLeft) >= 8) {
    return true;
  }

  // Group-level indent step (>= 8px): all items in `inner` share one edge that is
  // clearly indented relative to their wrapper heading (e.g. `<summary>`) or next outer sibling.
  if (match.wrapperHeading) {
    const headingInk = inkBounds(match.wrapperHeading);
    if (headingInk && firstInkLeft - headingInk.left >= 8) {
      return true;
    }
  }
  if (firstInkLeft - nextInkLeft >= 8) {
    return true;
  }

  return false;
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
    (el) => isVerticalFlowContainer(el) && isElementVisible(el),
  );

  for (const inner of candidates) {
    const innerItems = visibleChildren(inner);
    if (innerItems.length < 2) continue;
    const first = innerItems[0];
    const second = innerItems[1];
    const last = innerItems[innerItems.length - 1];
    if (!first || !second || !last) continue;
    // Ensure items actually stack vertically (skip multi-column/horizontal layouts).
    if (!areVerticallyStacked(first, second)) continue;
    // Only evaluate dense interactive row groups (skip general prose/card/region layouts).
    if (!isDenseInteractiveRow(first) || !isDenseInteractiveRow(second)) {
      continue;
    }

    const match = findOuterGroupSibling(inner);
    if (!match) continue;

    const firstInk = inkBounds(first);
    const secondInk = inkBounds(second);
    const lastInk = inkBounds(last);
    const nextInk = inkBounds(match.nextSibling);
    if (!firstInk || !secondInk || !lastInk || !nextInk) continue;

    if (
      hasNonProximityCue(
        first,
        second,
        match,
        firstInk.left,
        secondInk.left,
        nextInk.left,
      )
    ) {
      continue;
    }

    const boxGapInPx =
      second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
    const boxGapOutPx =
      match.nextSibling.getBoundingClientRect().top -
      match.outerGroup.getBoundingClientRect().bottom;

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
            message: `Optical ink gap inside ${describeElement(inner)} is ${Math.round(opticalGapInPx)}px (${Math.round(boxGapInPx)}px box gap + ${Math.round(hitAirInPx)}px hit/leading air) vs. ${Math.round(opticalGapOutPx)}px to next sibling (ratio ${opticalRatio.toFixed(2)}x < ${minRatio}x) with no non-proximity cue. Add a structural cue—data-axm-enclosure, data-axm-divider, a 2-edge indent step, or a hairline rail—or widen outer group separation so hit-box padding does not erase Gestalt grouping.`,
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
