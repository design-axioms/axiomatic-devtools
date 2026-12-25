/**
 * Pure browser-injectable audit engine for `@design-axioms/devtools`.
 *
 * Runs read-only DOM/computed-style checks inside any live document (Playwright
 * runner, CLI, or live `<axm-devtools>` Shadow DOM overlay):
 *   1. Document + container-level horizontal overflow attribution
 *   2. Zoom readiness (`px` vs `rem` font declarations, including `adoptedStyleSheets`)
 *   3. Spacing Algebra gap provenance (`inner > outer` without enclosure) + live
 *      Axiomatic Layout group telemetry (`Stack`, `Shelf`, `Cluster`, `Switcher`,
 *      `Grid`, `PairList`, `Shell`, `InlineSwitcher`)
 *   4. Static `@design-axioms/interaction` per-element audit (nested controls,
 *      semantics/toggles, WCAG 2.5.8 target separation, `#hash` arrival, drag/hover parity)
 *   5. Nightly experimental checks (physically absent from `stable` builds;
 *      compiled in only on `nightly` and activated explicitly via `options.experimental`)
 */
import * as interactionAuditor from "@design-axioms/interaction/auditor";
import {
  auditSnapshot,
  type AuditSnapshotResult,
  type ObservedRuntimeEvidence,
} from "@design-axioms/interaction/auditor";
import {
  attachElementRef,
  describeElement,
  isElementVisible,
  type BuildChannel,
  type CheckStatus,
  type DevtoolsFinding,
  type EngineAuditOptions,
  type EngineAuditResult,
  type ExperimentalCheckId,
  type InPageCheck,
  type LayoutGroupSnapshot,
  type ZoomReadinessReport,
} from "./types.ts";
import {
  checkSiblingCoherence as runSiblingCoherence,
  type SiblingCoherenceFinding,
} from "./sibling-coherence.ts";
import {
  checkForcedColorsState as runForcedColorsState,
  type ForcedColorsStateFinding,
} from "./forced-colors-state.ts";
import {
  checkStickyViewport as runStickyViewport,
  type StickyViewportFinding,
  type StickyViewportOptions,
} from "./sticky-viewport.ts";
import {
  checkOpticalGrouping as runOpticalGrouping,
  type OpticalGroupingFinding,
  type OpticalGroupingOptions,
} from "./optical-grouping.ts";
import {
  checkColorContrast as runColorContrast,
  type ColorContrastFinding,
  type ColorContrastOptions,
} from "./color-contrast.ts";

export type {
  ColorContrastDiagnosis,
  ColorContrastEvidence,
  ColorContrastFinding,
  ColorContrastOptions,
} from "./color-contrast.ts";
export type {
  ForcedColorsStateEvidence,
  ForcedColorsStateFinding,
} from "./forced-colors-state.ts";
export type {
  OpticalGroupingEvidence,
  OpticalGroupingFinding,
  OpticalGroupingOptions,
} from "./optical-grouping.ts";
export type {
  SiblingCoherenceEvidence,
  SiblingCoherenceFinding,
} from "./sibling-coherence.ts";
export type {
  StickyViewportEvidence,
  StickyViewportFinding,
  StickyViewportOptions,
} from "./sticky-viewport.ts";

/**
 * Advisory check auditing rendered HTML text elements against APCA W3
 * (`0.0.98G-4g`) contrast floors across light and dark color schemes,
 * distinguishing escape-hatch overrides on solved Axiomatic Color surfaces
 * from un-axiomatized colors (`AXM_DEVTOOLS_COLOR_CONTRAST`). Dead-code-stripped
 * in build channels above its manifest channel (`beta`/`stable`).
 */
export function checkColorContrast(
  doc: Document = document,
  options: ColorContrastOptions = {},
): ColorContrastFinding[] {
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_COLOR_CONTRAST) {
    return runColorContrast(doc, options);
  }
  return [];
}

/**
 * Advisory check auditing nested vertical interactive lists and disclosure
 * trees for invisible hit-box / leading air collapsing optical Gestalt
 * grouping (`AXM_DEVTOOLS_OPTICAL_GROUPING`). Dead-code-stripped in build
 * channels above its manifest channel (`beta`/`stable`).
 */
export function checkOpticalGrouping(
  doc: Document = document,
  options: OpticalGroupingOptions = {},
): OpticalGroupingFinding[] {
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING) {
    return runOpticalGrouping(doc, options);
  }
  return [];
}

/**
 * Advisory check auditing visible top-anchored sticky/fixed headers for excessive
 * viewport share and missing or insufficient `html scroll-padding-top`
 * (`AXM_DEVTOOLS_STICKY_VIEWPORT`). Dead-code-stripped in build channels above
 * its manifest channel (`beta`/`stable`).
 */
export function checkStickyViewport(
  doc: Document = document,
  options: StickyViewportOptions = {},
): StickyViewportFinding[] {
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT) {
    return runStickyViewport(doc, options);
  }
  return [];
}

/**
 * Advisory check auditing inverted surfaces, custom switches, and active/selected
 * toggle peers under `@media (forced-colors: active)` (`AXM_DEVTOOLS_FORCED_COLORS_STATE`).
 * Dead-code-stripped in build channels above its manifest channel (`beta`/`stable`).
 */
export function checkForcedColorsState(
  doc: Document = document,
): ForcedColorsStateFinding[] {
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_FORCED_COLORS_STATE) {
    return runForcedColorsState(doc);
  }
  return [];
}

/**
 * Advisory check detecting peer `Switcher` rows or flex rows wrapping
 * inconsistently within one list or grid (`AXM_DEVTOOLS_SIBLING_COHERENCE`).
 * Dead-code-stripped in build channels above its manifest channel (`beta`/`stable`).
 */
export function checkSiblingCoherence(
  doc: Document = document,
): SiblingCoherenceFinding[] {
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE) {
    return runSiblingCoherence(doc);
  }
  return [];
}

export {
  describeElement,
  isElementVisible,
  type BuildChannel,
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

/** Returns the compile-time build channel (`"nightly" | "alpha" | "beta" | "stable"`). */
export function buildChannel(): BuildChannel {
  switch (globalThis.__AXM_CHANNEL__) {
    case "nightly":
    case "alpha":
    case "beta":
    case "stable":
      return globalThis.__AXM_CHANNEL__;
    default:
      return "alpha";
  }
}

/**
 * Returns the nightly-only experimental in-page checks compiled into this build.
 * On `alpha`, `beta`, and `stable` builds (and on `nightly` when all checks
 * have graduated to `alpha` or above), this returns an empty list and `esbuild`
 * tree-shakes any gated nightly modules completely out of the bundle.
 */
export function availableExperimentalChecks(): readonly InPageCheck[] {
  return [];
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
            message: `Extends ${Math.round(o.right - viewportRight)}px past the ${viewportRight}px viewport (document scrollWidth=${docEl.scrollWidth}px). Replace fixed widths with adaptive @design-axioms/layout primitives (Switcher, Grid, or <axiomatic-scroll> / Shelf) so content adapts to its slot.`,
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
            message: `Document overflows viewport horizontally by ${docOverflow}px. Replace fixed widths with adaptive @design-axioms/layout primitives (Switcher, Grid, or <axiomatic-scroll> / Shelf) so content fits the viewport.`,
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
            message: `Container overflows internally by ${Math.round(spill)}px (scrollWidth=${el.scrollWidth}px > clientWidth=${el.clientWidth}px, overflow-x: ${style.overflowX}). Wrap intentional horizontal overflow in <axiomatic-scroll> or a Layout Shelf, truncate single-line labels with text-overflow: ellipsis, or let items adapt via Switcher / min-inline-size: 0.`,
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
  const sheets = new Set<CSSStyleSheet>(Array.from(doc.styleSheets));
  if (Array.isArray(doc.adoptedStyleSheets)) {
    for (const adopted of doc.adoptedStyleSheets) sheets.add(adopted);
  }
  for (const sheet of sheets) {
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
          message: `Stylesheets declare ${pxFontRuleCount} fixed px font-size rules and 0 rem lengths; root font-size preferences will not scale typography. Author font sizes in rem so 200% browser text zoom scales cleanly.`,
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
          message: `Found ${pxFontRuleCount} fixed px font-size declarations vs. ${remRuleCount} rem rules; some text may ignore root font-size scaling. Migrate fixed px font sizes to rem so 200% text zoom scales uniformly.`,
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
                  message: `Open inner block gap (${rowGapPx}px) exceeds enclosing ${describeElement(parent)} gap (${pRowGap}px) without an enclosure boundary. Add a data-axm-enclosure (e.g. data-axm-enclosure="card") between the groups, or tighten the inner group's data-axm-attachment tier so inner separation stays smaller than outer separation.`,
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

export interface RawInteractionFinding {
  readonly rule: string;
  readonly subrule?: string;
  readonly severity: "error" | "warning";
  readonly category: string;
  readonly scope: string;
  readonly selector: string;
  readonly label: string;
  readonly message: string;
  readonly evidence?: Record<string, unknown>;
  readonly el?: Element;
}

/**
 * Projects a `@design-axioms/interaction` snapshot into unified per-element
 * `DevtoolsFinding` entries, preferring first-class `snapshot.findings` when
 * present and falling back gracefully for `@design-axioms/interaction <= 0.1.0-alpha.4`.
 */
export function mapInteractionSnapshot(
  snapshot: AuditSnapshotResult & {
    readonly findings?: readonly RawInteractionFinding[];
  },
  fallbackEl?: Element,
): DevtoolsFinding[] {
  const findings: DevtoolsFinding[] = [];

  if (Array.isArray(snapshot.findings)) {
    for (const f of snapshot.findings) {
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "interaction",
            rule: `interaction.${f.rule}`,
            severity: f.severity,
            confidence:
              f.category === "normative-spec" && f.severity === "error"
                ? "confirmed"
                : "observed",
            selector: f.selector,
            message: f.message,
            evidence: {
              rule: f.rule,
              ...(f.subrule ? { subrule: f.subrule } : {}),
              category: f.category,
              scope: f.scope,
              label: f.label,
              ...(f.evidence ?? {}),
            },
          },
          f.el,
        ),
      );
    }
    return findings;
  }

  for (const issue of snapshot.spacing.hardFailures) {
    findings.push(
      attachElementRef(
        {
          schemaVersion: 1,
          check: "interaction",
          rule: "interaction.target-size-minimum",
          severity: "error",
          confidence: "confirmed",
          selector: describeElement(issue.el),
          message: `${issue.label}: ${issue.detail}`,
          evidence: {
            rule: "target-size-minimum",
            subrule: issue.type,
            tier: issue.tier,
            category: issue.category,
            label: issue.label,
          },
        },
        issue.el,
      ),
    );
  }
  for (const issue of snapshot.spacing.coarseWarnings) {
    findings.push(
      attachElementRef(
        {
          schemaVersion: 1,
          check: "interaction",
          rule: "interaction.target-size-minimum",
          severity: "warning",
          confidence: "observed",
          selector: describeElement(issue.el),
          message: `${issue.label}: ${issue.detail}`,
          evidence: {
            rule: "target-size-minimum",
            subrule: issue.type,
            tier: issue.tier,
            category: issue.category,
            label: issue.label,
          },
        },
        issue.el,
      ),
    );
  }

  for (const r of snapshot.results) {
    if (r.status !== "fail" && r.status !== "warn") continue;
    if (r.id === "target-size-minimum") continue;
    findings.push(
      attachElementRef(
        {
          schemaVersion: 1,
          check: "interaction",
          rule: `interaction.${r.id}`,
          severity: r.status === "fail" ? "error" : "warning",
          confidence:
            r.category === "normative-spec" ? "confirmed" : "observed",
          selector: "body",
          message: r.detail ? `${r.title}: ${r.detail}` : r.title,
          evidence: {
            id: r.id,
            title: r.title,
            category: r.category,
            scope: r.scope,
            status: r.status,
            detail: r.detail,
          },
        },
        fallbackEl,
      ),
    );
  }

  return findings;
}

export { interactionAuditor };

/**
 * Check 4: Static (and optionally Layer 1b probed) `@design-axioms/interaction`
 * audit pass inside the live document.
 *
 * Maps per-element `AuditFinding[]` 1:1 into `DevtoolsFinding` with exact
 * selectors and non-enumerable `element` refs so `<axm-devtools>` highlights
 * the exact offending control without double-injecting a second bundle.
 */
export function checkInteraction(
  doc: Document = document,
  observed?: ObservedRuntimeEvidence,
): {
  findings: DevtoolsFinding[];
} {
  if (!doc.body) return { findings: [] };
  const snapshot = auditSnapshot(doc.body, observed) as AuditSnapshotResult & {
    readonly findings?: readonly RawInteractionFinding[];
  };
  return { findings: mapInteractionSnapshot(snapshot, doc.body) };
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
  const siblingCoherence =
    globalThis.__AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE
      ? checkSiblingCoherence(doc)
      : [];
  const stickyViewport = globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT
    ? checkStickyViewport(doc)
    : [];
  const opticalGrouping = globalThis.__AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING
    ? checkOpticalGrouping(doc)
    : [];

  const findings: DevtoolsFinding[] = [
    ...overflow.findings,
    ...zoom.findings,
    ...layout.findings,
    ...siblingCoherence,
    ...stickyViewport,
    ...opticalGrouping,
  ];
  const checkStatuses: CheckStatus[] = [
    { check: "overflow-document", status: "complete" },
    { check: "overflow-container", status: "complete" },
    { check: "zoom-readiness", status: "complete" },
    { check: "gap-inversion", status: "complete" },
    ...(globalThis.__AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE
      ? [{ check: "sibling-coherence", status: "complete" as const }]
      : []),
    ...(globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT
      ? [{ check: "sticky-viewport", status: "complete" as const }]
      : []),
    ...(globalThis.__AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING
      ? [{ check: "optical-grouping", status: "complete" as const }]
      : []),
  ];
  const activeFeatureAliases = new Set<string>(
    checkStatuses.map((s) => s.check),
  );
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_SIBLING_COHERENCE) {
    activeFeatureAliases.add("AXM_DEVTOOLS_SIBLING_COHERENCE");
  }
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_STICKY_VIEWPORT) {
    activeFeatureAliases.add("AXM_DEVTOOLS_STICKY_VIEWPORT");
  }
  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_OPTICAL_GROUPING) {
    activeFeatureAliases.add("AXM_DEVTOOLS_OPTICAL_GROUPING");
  }

  const isForcedColors = Boolean(
    doc.defaultView &&
    typeof doc.defaultView.matchMedia === "function" &&
    doc.defaultView.matchMedia("(forced-colors: active)").matches,
  );

  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_FORCED_COLORS_STATE) {
    activeFeatureAliases.add("forced-colors-state");
    activeFeatureAliases.add("AXM_DEVTOOLS_FORCED_COLORS_STATE");
    if (!isForcedColors) {
      checkStatuses.push({
        check: "forced-colors-state",
        status: "skipped",
        reason:
          'Document is not in forced-colors: active mode; emulate forcedColors: "active" to run this check.',
      });
    } else {
      findings.push(...checkForcedColorsState(doc));
      checkStatuses.push({
        check: "forced-colors-state",
        status: "complete",
      });
    }
  }

  if (globalThis.__AXM_FEATURE_AXM_DEVTOOLS_COLOR_CONTRAST) {
    activeFeatureAliases.add("color-contrast");
    activeFeatureAliases.add("AXM_DEVTOOLS_COLOR_CONTRAST");
    if (isForcedColors) {
      checkStatuses.push({
        check: "color-contrast",
        status: "skipped",
        reason:
          "Skipped under forced-colors: active (system High Contrast overrides author colors; covered by forced-colors-state).",
      });
    } else {
      findings.push(...checkColorContrast(doc));
      checkStatuses.push({
        check: "color-contrast",
        status: "complete",
      });
    }
  }

  if (options.interaction !== false) {
    try {
      const interaction = checkInteraction(doc, options.interactionObserved);
      findings.push(...interaction.findings);
      checkStatuses.push({ check: "interaction", status: "complete" });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      findings.push({
        schemaVersion: 1,
        check: "interaction",
        rule: "interaction.skipped",
        severity: "info",
        confidence: "observed",
        selector: "document",
        message: `Interaction auditor skipped: ${reason}`,
      });
      checkStatuses.push({
        check: "interaction",
        status: "inconclusive",
        reason,
      });
    }
  } else {
    checkStatuses.push({ check: "interaction", status: "skipped" });
  }

  const expRequested = options.experimental;
  const available = availableExperimentalChecks();
  if (expRequested) {
    if (available.length === 0) {
      const requestedList = Array.isArray(expRequested)
        ? expRequested.filter((name) => !activeFeatureAliases.has(name))
        : (["experimental"] as const);
      for (const name of requestedList) {
        checkStatuses.push({
          check: name,
          status: "unsupported",
          reason:
            channel === "nightly"
              ? `No nightly-only experimental checks are currently registered for "${name}".`
              : `Experimental checks are physically absent from ${channel} builds; install @design-axioms/devtools@nightly to run them.`,
        });
      }
    } else {
      const matchedNames = new Set<string>(activeFeatureAliases);
      for (const check of available) {
        if (!matchesRequestedExperimental(check, expRequested)) {
          checkStatuses.push({
            check: check.id,
            ...(check.feature ? { feature: check.feature } : {}),
            status: "skipped",
          });
          continue;
        }
        matchedNames.add(check.id);
        if (check.feature) matchedNames.add(check.feature);
        const skipped = check.precondition?.(doc);
        if (skipped) {
          checkStatuses.push({
            check: check.id,
            ...(check.feature ? { feature: check.feature } : {}),
            status: skipped.status,
            reason: skipped.reason,
          });
          continue;
        }
        findings.push(...check.run(doc));
        checkStatuses.push({
          check: check.id,
          ...(check.feature ? { feature: check.feature } : {}),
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
