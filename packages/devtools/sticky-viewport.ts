/**
 * Sticky header viewport-share & `scroll-padding-top` audit (alpha default check).
 *
 * Audits visible `position: sticky` / `position: fixed` top headers for excessive
 * viewport height share and missing or insufficient `html scroll-padding-top` on
 * document-scrolling pages (`AXM_DEVTOOLS_STICKY_VIEWPORT`).
 */
import {
  attachElementRef,
  describeElement,
  type DevtoolsFinding,
} from "./types.ts";

export interface StickyViewportEvidence extends Record<string, unknown> {
  readonly stickyHeightPx: number;
  readonly viewportHeightPx: number;
  readonly viewportShare: number;
  readonly scrollPaddingTopPx: number;
}

export type StickyViewportFinding = DevtoolsFinding<StickyViewportEvidence>;

export interface StickyViewportOptions {
  /** Experimental default threshold for sticky chrome height / viewport height (default: 0.25). */
  readonly maxViewportShare?: number;
}

function isScrollContainerOverflow(value: string): boolean {
  return (
    value === "auto" ||
    value === "scroll" ||
    value === "hidden" ||
    value === "clip"
  );
}

/**
 * Returns true when `position: sticky` on `el` is scoped to an inner scroll
 * container rather than the document viewport.
 */
function hasInnerStickyScrollContainer(
  el: Element,
  doc: Document,
  viewportHeight: number,
): boolean {
  let current = el.parentElement;
  while (current && current !== doc.body && current !== doc.documentElement) {
    const s = getComputedStyle(current);
    if (
      isScrollContainerOverflow(s.overflowY) &&
      (current.scrollHeight > current.clientHeight + 1 ||
        current.clientHeight < viewportHeight - 16)
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

/**
 * Returns true when the root document itself can scroll vertically.
 * Locked-viewport app shells (`overflow-y: hidden` or non-overflowing
 * `height: 100vh`) do not scroll the document root, so `html scroll-padding-top`
 * is not required unless already configured to an insufficient positive value.
 */
function isDocumentScrollable(doc: Document): boolean {
  const rootStyle = getComputedStyle(doc.documentElement);
  if (rootStyle.overflowY === "hidden" || rootStyle.overflowY === "clip") {
    return false;
  }
  const scrollingEl = doc.scrollingElement ?? doc.documentElement;
  if (scrollingEl === doc.body) {
    const bodyStyle = getComputedStyle(doc.body);
    if (bodyStyle.overflowY === "hidden" || bodyStyle.overflowY === "clip") {
      return false;
    }
  }
  return scrollingEl.scrollHeight > scrollingEl.clientHeight + 1;
}

/**
 * Audits visible `position: sticky` / `position: fixed` top headers for:
 *   1. Excessive viewport height share (`stickyHeight / viewportHeight > maxViewportShare`)
 *   2. Missing or insufficient `scroll-padding-top` on `html` relative to sticky height
 *      (when the document scrolls vertically, or when `html scroll-padding-top` is explicitly
 *      set to a positive value smaller than the sticky header)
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
  const checkScrollPadding =
    isDocumentScrollable(doc) || scrollPaddingTopPx > 0;
  const findings: StickyViewportFinding[] = [];

  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    if (el.tagName === "AXM-DEVTOOLS") continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (style.position !== "sticky" && style.position !== "fixed") continue;
    // Skip `position: sticky` bars scoped to inner scrollable panes rather than the document root.
    if (
      style.position === "sticky" &&
      hasInnerStickyScrollContainer(el, doc, viewportHeight)
    ) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    // Only inspect top-anchored chrome bars spanning most of the viewport width
    if (rect.height <= 0 || rect.top > 32) continue;
    if (rect.width < doc.documentElement.clientWidth * 0.5) continue;

    const share = rect.height / viewportHeight;
    const evidence: StickyViewportEvidence = {
      stickyHeightPx: Math.round(rect.height),
      viewportHeightPx: viewportHeight,
      viewportShare: Number(share.toFixed(3)),
      scrollPaddingTopPx: Math.round(scrollPaddingTopPx),
    };

    if (share > maxShare) {
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "sticky-viewport",
            rule: "sticky-viewport.share",
            severity: share > 0.35 ? "error" : "warning",
            confidence: "confirmed",
            selector: describeElement(el),
            message: `Sticky header consumes ${Math.round(share * 100)}% (${Math.round(rect.height)}px / ${viewportHeight}px) of the viewport height. Keep sticky chrome compact or unstick secondary bars at narrow widths and 200% text zoom so reading space stays dominant.`,
            evidence,
          },
          el,
        ),
      );
    }

    if (checkScrollPadding && scrollPaddingTopPx + 2 < rect.height) {
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "sticky-viewport",
            rule: "sticky-viewport.scroll-padding",
            severity: "warning",
            confidence: "observed",
            selector: describeElement(el),
            message: `Sticky header is ${Math.round(rect.height)}px tall, exceeding html scroll-padding-top (${Math.round(scrollPaddingTopPx)}px); anchored headings may land under it. Set html { scroll-padding-top: ${Math.ceil(rect.height)}px } (or use @design-axioms/layout Shell) so #hash navigation and focus scroll clear the sticky bar.`,
            evidence,
          },
          el,
        ),
      );
    }
  }

  return findings;
}
