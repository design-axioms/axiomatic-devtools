/**
 * Pure browser-injectable audit engine for `@design-axioms/devtools`.
 *
 * Runs read-only DOM/computed-style checks inside any live document (Playwright
 * runner, CLI, or live `<axm-devtools>` Shadow DOM overlay):
 *   1. Document + container-level horizontal overflow attribution
 *   2. Zoom readiness (`px` vs `rem` font declarations)
 *   3. Spacing Algebra gap provenance (`inner > outer` without enclosure) + live
 *      Axiomatic Layout group telemetry (`Stack`, `Shelf`, `Cluster`, `Switcher`,
 *      `Grid`, `PairList`, `Shell`, `InlineSwitcher`)
 *   4. Nightly experimental checks (physically absent from `stable` builds;
 *      compiled in only on `nightly` and activated explicitly via `options.experimental`)
 */
import {
  attachElementRef,
  describeElement,
  isElementVisible,
  type CheckStatus,
  type DevtoolsFinding,
  type EngineAuditOptions,
  type EngineAuditResult,
  type ExperimentalCheckId,
  type InPageCheck,
  type LayoutGroupSnapshot,
  type ZoomReadinessReport,
} from "./types.ts";
import { checkStickyViewport } from "./experimental/sticky-viewport.ts";
import { checkSiblingCoherence } from "./experimental/sibling-coherence.ts";
import { checkOpticalGrouping } from "./experimental/optical-grouping.ts";

declare global {
  var __AXM_CHANNEL__: "stable" | "nightly" | undefined;
  var __AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT: boolean | undefined;
  var __AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE: boolean | undefined;
  var __AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING: boolean | undefined;
}

export {
  describeElement,
  isElementVisible,
  type CheckId,
  type CheckStatus,
  type CheckStatusKind,
  type Confidence,
  type DevtoolsFinding,
  type EngineAuditOptions,
  type EngineAuditResult,
  type ExperimentalCheckId,
  type InPageCheck,
  type LayoutGroupSnapshot,
  type Severity,
  type StableCheckId,
  type ZoomReadinessReport,
} from "./types.ts";

/** Returns the compile-time build channel (`"stable"` or `"nightly"`). */
export function buildChannel(): "stable" | "nightly" {
  return globalThis.__AXM_CHANNEL__ === "nightly" ? "nightly" : "stable";
}

/**
 * Returns the experimental in-page checks compiled into this build.
 * On `stable` builds, `esbuild` replaces every `__AXM_FEATURE_*` flag with
 * `false` and tree-shakes the experimental modules completely out of the bundle.
 */
export function availableExperimentalChecks(): readonly InPageCheck[] {
  const checks: InPageCheck[] = [];
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT) {
    checks.push({
      id: "sticky-viewport",
      feature: "AXM_DEVTOOLS_STICKY_VIEWPORT",
      run: (doc) => checkStickyViewport(doc),
    });
  }
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE) {
    checks.push({
      id: "sibling-coherence",
      feature: "AXM_DEVTOOLS_SIBLING_COHERENCE",
      run: (doc) => checkSiblingCoherence(doc),
    });
  }
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING) {
    checks.push({
      id: "optical-grouping",
      feature: "AXM_DEVTOOLS_OPTICAL_GROUPING",
      run: (doc) => checkOpticalGrouping(doc),
    });
  }
  return checks;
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
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "overflow-document",
            rule: "overflow.document",
            severity: "error",
            confidence: "confirmed",
            selector: describeElement(o.el),
            message: `Extends ${Math.round(o.right - viewportRight)}px past the ${viewportRight}px viewport (document scrollWidth=${docEl.scrollWidth}px).`,
            evidence: {
              overflowPx: Math.round(o.right - viewportRight),
              documentOverflowPx: docOverflow,
              display: o.style.display,
              flexWrap: o.style.flexWrap,
              whiteSpace: o.style.whiteSpace,
            },
          },
          o.el,
        ),
      );
    }
    if (outermost.length === 0) {
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "overflow-document",
            rule: "overflow.document",
            severity: "error",
            confidence: "confirmed",
            selector: "html",
            message: `Document overflows viewport horizontally by ${docOverflow}px.`,
            evidence: { documentOverflowPx: docOverflow },
          },
          docEl,
        ),
      );
    }
  }

  // Container-level overflow: non-scrollable containers whose content spills past clientWidth.
  const seenContainers = new Set<Element>();
  for (const el of Array.from(doc.body.querySelectorAll("*"))) {
    if (seenContainers.has(el)) continue;
    const style = getComputedStyle(el);
    if (!isElementVisible(el, style)) continue;
    const truncatesWithEllipsis =
      style.textOverflow === "ellipsis" &&
      (style.overflowX === "hidden" || style.overflowX === "clip");
    if (
      style.overflowX === "auto" ||
      style.overflowX === "scroll" ||
      truncatesWithEllipsis ||
      el.getAttribute("data-axm")?.toLowerCase() === "shelf" ||
      el.tagName === "PRE" ||
      el.tagName === "CODE" ||
      el.tagName === "TABLE"
    ) {
      continue;
    }
    const spill = el.scrollWidth - el.clientWidth;
    if (spill > 2 && el.clientWidth > 20) {
      const childSpills = Array.from(el.children).some(
        (c) => c.scrollWidth - c.clientWidth > 2 && c.clientWidth > 20,
      );
      if (childSpills) continue;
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
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "overflow-container",
            rule: "overflow.container",
            severity: "warning",
            confidence: "observed",
            selector: describeElement(el),
            message: `Container overflows internally by ${Math.round(spill)}px (scrollWidth=${el.scrollWidth}px > clientWidth=${el.clientWidth}px, overflow-x: ${style.overflowX}).`,
            evidence: {
              spillPx: Math.round(spill),
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              overflowX: style.overflowX,
            },
          },
          el,
        ),
      );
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
    findings.push(
      attachElementRef(
        {
          schemaVersion: 1,
          check: "zoom-readiness",
          rule: "zoom-readiness.px-only",
          severity: "error",
          confidence: "confirmed",
          selector: "html",
          message: `Stylesheets declare ${pxFontRuleCount} fixed px font-size rules and 0 rem lengths; root font-size preferences will not scale typography.`,
          evidence: {
            htmlFontSizePx,
            bodyFontSizePx,
            remRuleCount,
            pxFontRuleCount,
          },
        },
        doc.documentElement,
      ),
    );
  } else if (pxFontRuleCount > remRuleCount * 2 && pxFontRuleCount >= 10) {
    findings.push(
      attachElementRef(
        {
          schemaVersion: 1,
          check: "zoom-readiness",
          rule: "zoom-readiness.px-heavy",
          severity: "warning",
          confidence: "observed",
          selector: "html",
          message: `Found ${pxFontRuleCount} fixed px font-size declarations vs. ${remRuleCount} rem rules; some text may ignore root font-size scaling.`,
          evidence: {
            htmlFontSizePx,
            bodyFontSizePx,
            remRuleCount,
            pxFontRuleCount,
          },
        },
        doc.documentElement,
      ),
    );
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

/** Check 3: Live Axiomatic Layout telemetry + Spacing Algebra gap provenance (`inner > outer`). */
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

    layoutGroups.push(
      attachElementRef(
        {
          selector: describeElement(el),
          kind,
          depth,
          attachment: el.getAttribute("data-axm-attachment"),
          framing: el.getAttribute("data-axm-framing"),
          arrangement: el.getAttribute("data-axm-arrangement"),
          columns: el.getAttribute("data-axm-columns"),
          pairsLayout: el.getAttribute("data-axm-pairs-layout"),
          rowGapPx,
          columnGapPx,
          memberCount,
        },
        el,
      ),
    );

    const isBlockAxis =
      kind.toLowerCase() === "stack" ||
      (kind.toLowerCase() === "switcher" &&
        el.getAttribute("data-axm-arrangement") !== "row") ||
      kind.toLowerCase() === "grid" ||
      kind.toLowerCase() === "pairlist";

    if (!isBlockAxis || memberCount < 2 || rowGapPx <= 0) continue;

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
          pKind === "grid" ||
          pKind === "pairlist";
        if (pBlock) {
          const pStyle = getComputedStyle(parent);
          const pRowGap = Number.parseFloat(pStyle.rowGap) || 0;
          const pMembers = Array.from(parent.children).filter(
            (c) =>
              !c.hasAttribute("data-axm-mechanical") &&
              !c.hasAttribute("hidden"),
          ).length;
          if (pMembers >= 2 && pRowGap > 0 && rowGapPx > pRowGap + 0.5) {
            findings.push(
              attachElementRef(
                {
                  schemaVersion: 1,
                  check: "gap-inversion",
                  rule: "spacing-algebra.gap-inversion",
                  severity: "warning",
                  confidence: "observed",
                  selector: describeElement(el),
                  message: `Open inner block gap (${rowGapPx}px) exceeds enclosing ${describeElement(parent)} gap (${pRowGap}px) without an enclosure boundary.`,
                  evidence: {
                    innerSelector: describeElement(el),
                    outerSelector: describeElement(parent),
                    innerRowGapPx: rowGapPx,
                    outerRowGapPx: pRowGap,
                  },
                },
                el,
              ),
            );
          }
          break;
        }
      }
      parent = parent.parentElement;
    }
  }

  return { layoutGroups, findings };
}

function matchesRequestedExperimental(
  check: InPageCheck,
  requested: true | readonly string[],
): boolean {
  if (requested === true) return true;
  return requested.some(
    (name) => name === check.id || (check.feature && name === check.feature),
  );
}

/** Runs all synchronous in-page checks (plus explicitly requested nightly checks on nightly builds). */
export function runEngineAudit(
  doc: Document = document,
  options: EngineAuditOptions = {},
): EngineAuditResult {
  const channel = buildChannel();
  const overflow = checkOverflow(doc);
  const zoom = checkZoomReadiness(doc);
  const layout = checkLayoutAndGaps(doc);

  const findings: DevtoolsFinding[] = [
    ...overflow.findings,
    ...zoom.findings,
    ...layout.findings,
  ];
  const checkStatuses: CheckStatus[] = [
    { check: "overflow-document", status: "complete" },
    { check: "overflow-container", status: "complete" },
    { check: "zoom-readiness", status: "complete" },
    { check: "gap-inversion", status: "complete" },
  ];

  const expRequested = options.experimental;
  const available = availableExperimentalChecks();
  if (expRequested) {
    if (available.length === 0) {
      const requestedList = Array.isArray(expRequested)
        ? expRequested
        : (["experimental"] as const);
      for (const name of requestedList) {
        checkStatuses.push({
          check: name,
          status: "unsupported",
          reason: `Experimental checks are physically absent from ${channel} builds; install @design-axioms/devtools@nightly to run them.`,
        });
      }
    } else {
      const matchedNames = new Set<string>();
      for (const check of available) {
        if (!matchesRequestedExperimental(check, expRequested)) {
          checkStatuses.push({
            check: check.id,
            feature: check.feature,
            status: "skipped",
          });
          continue;
        }
        matchedNames.add(check.id);
        if (check.feature) matchedNames.add(check.feature);
        findings.push(...check.run(doc));
        checkStatuses.push({
          check: check.id,
          feature: check.feature,
          status: "complete",
        });
      }
      if (Array.isArray(expRequested)) {
        for (const name of expRequested) {
          if (!matchedNames.has(name)) {
            checkStatuses.push({
              check: name as ExperimentalCheckId,
              status: "unsupported",
              reason: `Unknown or uncompiled experimental check "${name}".`,
            });
          }
        }
      }
    }
  }

  return {
    channel,
    url: doc.location?.href ?? "",
    viewport: {
      width: doc.documentElement.clientWidth,
      height: doc.documentElement.clientHeight,
    },
    documentOverflowPx: overflow.documentOverflowPx,
    zoomReadiness: zoom.report,
    layoutGroups: layout.layoutGroups,
    findings,
    checkStatuses,
  };
}
