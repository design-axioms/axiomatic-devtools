/**
 * Pure browser-injectable audit engine for `@design-axioms/devtools`.
 *
 * Runs read-only DOM/computed-style checks inside any live document (Playwright
 * or future in-browser `<axm-devtools>` overlay):
 *   1. Document + container-level horizontal overflow attribution
 *   2. Zoom readiness (`px` root/body fonts, `rem` stylesheet usage)
 *   3. Spacing Algebra gap provenance (`inner >= outer` inversions + live
 *      Axiomatic Layout group telemetry: `Switcher`, `Grid`, `Stack`, `Lead`, `Cluster`)
 *   4. Runtime state snapshot for path-independence latch comparison
 */

export type Severity = "error" | "warning" | "info";

export interface DevtoolsFinding {
  readonly check:
    | "overflow-document"
    | "overflow-container"
    | "zoom-readiness"
    | "gap-inversion"
    | "layout-latch"
    | "resize-observer-loop"
    | "interaction";
  readonly severity: Severity;
  readonly selector: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export interface LayoutGroupSnapshot {
  readonly selector: string;
  readonly kind: string;
  /** Number of enclosing `[data-axm]` ancestors (0 = top-level group). */
  readonly depth: number;
  readonly attachment: string | null;
  readonly framing: string | null;
  readonly arrangement: string | null;
  readonly columns: string | null;
  readonly rowGapPx: number;
  readonly columnGapPx: number;
  readonly memberCount: number;
}

export interface ZoomReadinessReport {
  readonly htmlFontSizePx: number;
  readonly bodyFontSizePx: number;
  readonly remRuleCount: number;
  readonly pxFontRuleCount: number;
  readonly scalable: boolean;
}

export interface EngineAuditResult {
  readonly url: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly documentOverflowPx: number;
  readonly zoomReadiness: ZoomReadinessReport;
  readonly layoutGroups: readonly LayoutGroupSnapshot[];
  readonly findings: readonly DevtoolsFinding[];
}

/** Builds a concise, human-readable CSS selector for an element. */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const classes = Array.from(el.classList)
    .filter((c) => !c.startsWith("s-") && !c.startsWith("svelte-"))
    .slice(0, 2);
  const axm = el.getAttribute("data-axm");
  const base = classes.length > 0 ? `${tag}.${classes.join(".")}` : tag;
  return axm ? `${base}[data-axm="${axm}"]` : base;
}

function isElementVisible(el: Element, style: CSSStyleDeclaration): boolean {
  if (el.tagName === "AXM-DEVTOOLS") return false;
  if (style.display === "none" || style.visibility === "hidden") return false;
  if (el.hasAttribute("hidden") || el.hasAttribute("data-axm-mechanical")) {
    return false;
  }
  const closedDetails = el.closest("details:not([open])");
  if (closedDetails && el.closest("summary") === null) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

/** Check 1: Document + container-level horizontal overflow attribution. */
export function checkOverflow(doc: Document): {
  documentOverflowPx: number;
  findings: DevtoolsFinding[];
} {
  const findings: DevtoolsFinding[] = [];
  const docEl = doc.documentElement;
  const docOverflow = Math.max(0, docEl.scrollWidth - docEl.clientWidth);
  const viewportRight = docEl.clientWidth;

  if (docOverflow > 1) {
    // Find the outermost visible offender(s) extending past the viewport edge.
    const offenders: Array<{
      el: Element;
      right: number;
      style: CSSStyleDeclaration;
    }> = [];
    for (const el of Array.from(doc.body.querySelectorAll("*"))) {
      const style = getComputedStyle(el);
      if (!isElementVisible(el, style)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.right > viewportRight + 1) {
        offenders.push({ el, right: rect.right, style });
      }
    }
    // Keep outermost offenders (not descendants of an already-listed offender with >= right)
    const outermost = offenders.filter(
      (cand) =>
        !offenders.some(
          (other) =>
            other.el !== cand.el &&
            other.el.contains(cand.el) &&
            other.right >= cand.right - 1,
        ),
    );
    for (const o of outermost.slice(0, 5)) {
      findings.push({
        check: "overflow-document",
        severity: "error",
        selector: describeElement(o.el),
        message: `Extends ${Math.round(o.right - viewportRight)}px past the ${viewportRight}px viewport (document scrollWidth=${docEl.scrollWidth}px).`,
        details: {
          overflowPx: Math.round(o.right - viewportRight),
          documentOverflowPx: docOverflow,
          display: o.style.display,
          flexWrap: o.style.flexWrap,
          whiteSpace: o.style.whiteSpace,
        },
      });
    }
    if (outermost.length === 0) {
      findings.push({
        check: "overflow-document",
        severity: "error",
        selector: "html",
        message: `Document overflows viewport horizontally by ${docOverflow}px.`,
        details: { documentOverflowPx: docOverflow },
      });
    }
  }

  // Container-level overflow: non-scrollable containers whose content spills past clientWidth.
  const seenContainers = new Set<Element>();
  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    if (seenContainers.has(el)) continue;
    const style = getComputedStyle(el);
    if (!isElementVisible(el, style)) continue;
    // Intentional horizontal scrollers (e.g., Shelf, code blocks) are exempt.
    if (
      style.overflowX === "auto" ||
      style.overflowX === "scroll" ||
      el.getAttribute("data-axm")?.toLowerCase() === "shelf" ||
      el.tagName === "PRE" ||
      el.tagName === "CODE" ||
      el.tagName === "TABLE"
    ) {
      continue;
    }
    const spill = el.scrollWidth - el.clientWidth;
    if (spill > 2 && el.clientWidth > 20) {
      // Only report leaf-most spilling containers (skip ancestors whose child already spills)
      const childSpills = Array.from(el.children).some(
        (c) => c.scrollWidth - c.clientWidth > 2 && c.clientWidth > 20,
      );
      if (childSpills) continue;
      // Ignore `overflow-x: visible` containers whose overflow is caused solely
      // by an intentionally positioned (`absolute`/`fixed`) adornment that still
      // fits inside the viewport (e.g., an external resize handle `#grip`).
      if (style.overflowX === "visible") {
        const elRect = el.getBoundingClientRect();
        const inFlowSpills = Array.from(el.children).some((c) => {
          const cs = getComputedStyle(c);
          if (cs.position === "absolute" || cs.position === "fixed") {
            return false;
          }
          return c.getBoundingClientRect().right > elRect.right + 2;
        });
        if (!inFlowSpills) continue;
      }
      seenContainers.add(el);
      findings.push({
        check: "overflow-container",
        severity: "warning",
        selector: describeElement(el),
        message: `Container overflows internally by ${Math.round(spill)}px (scrollWidth=${el.scrollWidth}px > clientWidth=${el.clientWidth}px, overflow-x: ${style.overflowX}).`,
        details: {
          spillPx: Math.round(spill),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          overflowX: style.overflowX,
        },
      });
    }
  }

  return { documentOverflowPx: docOverflow, findings };
}

/** Check 2: Zoom readiness (detect fixed px root/body fonts and rem adoption). */
export function checkZoomReadiness(doc: Document): {
  report: ZoomReadinessReport;
  findings: DevtoolsFinding[];
} {
  const findings: DevtoolsFinding[] = [];
  const htmlFontSizePx = Number.parseFloat(
    getComputedStyle(doc.documentElement).fontSize,
  );
  const bodyFontSizePx = Number.parseFloat(getComputedStyle(doc.body).fontSize);

  let remRuleCount = 0;
  let pxFontRuleCount = 0;
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    const visit = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if ("cssRules" in rule && (rule as CSSGroupingRule).cssRules) {
          visit((rule as CSSGroupingRule).cssRules);
        }
        if (rule instanceof CSSStyleRule) {
          const cssText = rule.style.cssText;
          if (/\b\d*\.?\d+rem\b/.test(cssText)) remRuleCount++;
          const fs = rule.style.fontSize;
          if (fs && /^\d*\.?\d+px$/.test(fs.trim())) pxFontRuleCount++;
        }
      }
    };
    visit(rules);
  }

  const scalable = remRuleCount > 0 || pxFontRuleCount === 0;
  if (!scalable) {
    findings.push({
      check: "zoom-readiness",
      severity: "error",
      selector: "html",
      message: `Stylesheets declare ${pxFontRuleCount} fixed px font-size rules and 0 rem lengths; root font-size preferences will not scale typography.`,
      details: {
        htmlFontSizePx,
        bodyFontSizePx,
        remRuleCount,
        pxFontRuleCount,
      },
    });
  } else if (pxFontRuleCount > remRuleCount * 2 && pxFontRuleCount >= 10) {
    findings.push({
      check: "zoom-readiness",
      severity: "warning",
      selector: "html",
      message: `Found ${pxFontRuleCount} fixed px font-size declarations vs. ${remRuleCount} rem rules; some text may ignore root font-size scaling.`,
      details: {
        htmlFontSizePx,
        bodyFontSizePx,
        remRuleCount,
        pxFontRuleCount,
      },
    });
  }

  return {
    report: {
      htmlFontSizePx,
      bodyFontSizePx,
      remRuleCount,
      pxFontRuleCount,
      scalable,
    },
    findings,
  };
}

/** Check 3: Live Axiomatic Layout telemetry + Spacing Algebra gap provenance (`inner >= outer`). */
export function checkLayoutAndGaps(doc: Document): {
  layoutGroups: LayoutGroupSnapshot[];
  findings: DevtoolsFinding[];
} {
  const layoutGroups: LayoutGroupSnapshot[] = [];
  const findings: DevtoolsFinding[] = [];

  const groups = Array.from(doc.querySelectorAll("[data-axm]"));
  for (const el of groups) {
    const style = getComputedStyle(el);
    if (!isElementVisible(el, style)) continue;
    const kind = el.getAttribute("data-axm") ?? "";
    const rowGapPx = Number.parseFloat(style.rowGap) || 0;
    const columnGapPx = Number.parseFloat(style.columnGap) || 0;
    const memberCount = Array.from(el.children).filter(
      (c) =>
        !c.hasAttribute("data-axm-mechanical") && !c.hasAttribute("hidden"),
    ).length;

    let depth = 0;
    for (let anc = el.parentElement; anc; anc = anc.parentElement) {
      if (anc.hasAttribute("data-axm")) depth++;
    }

    layoutGroups.push({
      selector: describeElement(el),
      kind,
      depth,
      attachment: el.getAttribute("data-axm-attachment"),
      framing: el.getAttribute("data-axm-framing"),
      arrangement: el.getAttribute("data-axm-arrangement"),
      columns: el.getAttribute("data-axm-columns"),
      rowGapPx,
      columnGapPx,
      memberCount,
    });

    // Check open vertical nesting (`inner rowGap > outer rowGap` without an
    // intervening `[data-axm-enclosure]` that absorbs grouping pressure).
    const isBlockAxis =
      kind.toLowerCase() === "stack" ||
      (kind.toLowerCase() === "switcher" &&
        el.getAttribute("data-axm-arrangement") !== "row") ||
      kind.toLowerCase() === "grid";

    if (!isBlockAxis || memberCount < 2 || rowGapPx <= 0) continue;

    // Walk up to find the nearest enclosing block-axis Axiomatic group before any enclosure.
    let parent: Element | null = el.parentElement;
    let crossedEnclosure = el.hasAttribute("data-axm-enclosure");
    while (parent && !crossedEnclosure) {
      if (parent.hasAttribute("data-axm-enclosure")) {
        crossedEnclosure = true;
        break;
      }
      if (parent.hasAttribute("data-axm")) {
        const pKind = (parent.getAttribute("data-axm") ?? "").toLowerCase();
        const pBlock =
          pKind === "stack" ||
          (pKind === "switcher" &&
            parent.getAttribute("data-axm-arrangement") !== "row") ||
          pKind === "grid";
        if (pBlock) {
          const pStyle = getComputedStyle(parent);
          const pRowGap = Number.parseFloat(pStyle.rowGap) || 0;
          const pMembers = Array.from(parent.children).filter(
            (c) =>
              !c.hasAttribute("data-axm-mechanical") &&
              !c.hasAttribute("hidden"),
          ).length;
          if (pMembers >= 2 && pRowGap > 0 && rowGapPx > pRowGap + 0.5) {
            findings.push({
              check: "gap-inversion",
              severity: "warning",
              selector: describeElement(el),
              message: `Open inner block gap (${rowGapPx}px) exceeds enclosing ${describeElement(parent)} gap (${pRowGap}px) without an enclosure boundary.`,
              details: {
                innerSelector: describeElement(el),
                outerSelector: describeElement(parent),
                innerRowGapPx: rowGapPx,
                outerRowGapPx: pRowGap,
              },
            });
          }
          break;
        }
      }
      parent = parent.parentElement;
    }
  }

  return { layoutGroups, findings };
}

/** Runs all synchronous in-page v0 checks and returns a structured result. */
export function runEngineAudit(doc: Document = document): EngineAuditResult {
  const overflow = checkOverflow(doc);
  const zoom = checkZoomReadiness(doc);
  const layout = checkLayoutAndGaps(doc);

  return {
    url: doc.location?.href ?? "",
    viewport: {
      width: doc.documentElement.clientWidth,
      height: doc.documentElement.clientHeight,
    },
    documentOverflowPx: overflow.documentOverflowPx,
    zoomReadiness: zoom.report,
    layoutGroups: layout.layoutGroups,
    findings: [...overflow.findings, ...zoom.findings, ...layout.findings],
  };
}
