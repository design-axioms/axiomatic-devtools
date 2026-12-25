/**
 * Shared audit contract for `@design-axioms/devtools`.
 *
 * Every check—whether stable in-page, nightly experimental, or Playwright
 * runner—emits one unified `DevtoolsFinding` shape carrying structured
 * provenance (`check`, `rule`, `confidence`, optional `feature` flag, and
 * `evidence`). Live in-page audits also keep a non-enumerable `element` ref
 * for exact highlight targeting in `<axm-devtools>` without breaking JSON
 * serialization or Playwright structured-clone transport.
 */

import type { ObservedRuntimeEvidence } from "@design-axioms/interaction/auditor";

export type Severity = "error" | "warning" | "info";

export type Confidence = "confirmed" | "observed" | "heuristic";

export type StableCheckId =
  | "overflow-document"
  | "overflow-container"
  | "zoom-readiness"
  | "gap-inversion"
  | "sibling-coherence"
  | "forced-colors-state"
  | "sticky-viewport"
  | "optical-grouping"
  | "color-contrast"
  | "layout-latch"
  | "resize-observer-loop"
  | "interaction"
  | "interaction-probes";

/** Open string union for nightly experimental check IDs without leaking nightly-only names into stable `.d.ts`. */
export type ExperimentalCheckId = string & {};

export type CheckId = StableCheckId | ExperimentalCheckId;

export type CheckStatusKind =
  "complete" | "partial" | "unsupported" | "skipped" | "inconclusive";

export interface CheckStatus {
  readonly check: string;
  readonly feature?: string;
  readonly status: CheckStatusKind;
  readonly reason?: string;
}

export interface DevtoolsFinding<
  E extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly schemaVersion: 1;
  readonly check: CheckId;
  readonly rule: string;
  readonly feature?: string;
  readonly severity: Severity;
  readonly confidence: Confidence;
  readonly selector: string;
  readonly message: string;
  readonly evidence?: E;
  /**
   * Optional live DOM element reference attached as a non-enumerable property
   * inside same-document audits so `<axm-devtools>` highlights the exact node
   * even when `selector` matches multiple siblings. Omitted in JSON / IPC.
   */
  readonly element?: Element;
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
  readonly pairsLayout: string | null;
  readonly rowGapPx: number;
  readonly columnGapPx: number;
  readonly memberCount: number;
  /** Non-enumerable live DOM ref for exact overlay highlighting. */
  readonly element?: Element;
}

export interface ZoomReadinessReport {
  readonly htmlFontSizePx: number;
  readonly bodyFontSizePx: number;
  readonly remRuleCount: number;
  readonly pxFontRuleCount: number;
  readonly scalable: boolean;
}

export interface EngineAuditOptions {
  /**
   * Include `@design-axioms/interaction` static in-page checks (default: `true`).
   * Runs inside `runEngineAudit()` so both Playwright runs and the live
   * `<axm-devtools>` overlay highlight exact interaction violations without
   * double-injecting a second browser bundle.
   */
  readonly interaction?: boolean;
  /**
   * Optional Layer 1b behavioral evidence collected externally (e.g. via
   * `collectProbes()` in `@design-axioms/interaction`) and merged into the
   * strictly read-only `auditSnapshot(doc.body, interactionObserved)` pass.
   */
  readonly interactionObserved?: ObservedRuntimeEvidence;
  /**
   * Opt-in activation for nightly experimental checks.
   * - `false` / omitted (default): run only stable checks.
   * - `true`: run all experimental checks compiled into this channel.
   * - `readonly string[]`: run only the named experimental checks (by check id
   *   or canonical `AXM_DEVTOOLS_*` feature flag name).
   *
   * On `stable` builds, experimental checks are physically stripped at build
   * time; requesting them records `CheckStatus` `"unsupported"` instead of
   * silently reporting 0 findings.
   */
  readonly experimental?: boolean | readonly string[];
}

export type BuildChannel = "nightly" | "alpha" | "beta" | "stable";

export interface EngineAuditResult {
  readonly channel: BuildChannel;
  readonly url: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly documentOverflowPx: number;
  readonly zoomReadiness: ZoomReadinessReport;
  readonly layoutGroups: readonly LayoutGroupSnapshot[];
  readonly findings: readonly DevtoolsFinding[];
  readonly checkStatuses: readonly CheckStatus[];
}

export interface InPageCheck {
  readonly id: CheckId;
  readonly feature?: string;
  /** Optional runtime environment guard; returns a non-complete status when the check cannot run in the current state. */
  precondition?(doc: Document): {
    readonly status: Exclude<CheckStatusKind, "complete">;
    readonly reason: string;
  } | null;
  run(doc: Document): DevtoolsFinding[];
}

/** Attaches a non-enumerable `element` reference so `JSON.stringify` and `assert.deepEqual` stay clean. */
export function attachElementRef<T extends object>(
  target: T,
  element: Element | undefined,
): T {
  if (element) {
    Object.defineProperty(target, "element", {
      value: element,
      enumerable: false,
      configurable: true,
    });
  }
  return target;
}

function escapeSelectorIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function escapeSelectorAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Builds a concise, valid CSS selector for an element. */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${escapeSelectorIdent(el.id)}`;
  const classes = Array.from(el.classList)
    .filter((c) => !c.startsWith("s-") && !c.startsWith("svelte-"))
    .slice(0, 2)
    .map(escapeSelectorIdent);
  const axm = el.getAttribute("data-axm");
  const base = classes.length > 0 ? `${tag}.${classes.join(".")}` : tag;
  return axm ? `${base}[data-axm="${escapeSelectorAttrValue(axm)}"]` : base;
}

export function isElementVisible(
  el: Element,
  style: CSSStyleDeclaration = getComputedStyle(el),
): boolean {
  if (
    el.tagName === "AXM-DEVTOOLS" ||
    el.hasAttribute("hidden") ||
    el.hasAttribute("data-axm-mechanical") ||
    el.closest("axm-devtools, [data-axm-mechanical]") !== null
  ) {
    return false;
  }
  if (style.display === "none" || style.visibility === "hidden") return false;
  const closedDetails = el.closest("details:not([open])");
  if (closedDetails && el.closest("summary") === null) return false;
  if (typeof el.checkVisibility === "function") {
    if (
      !el.checkVisibility({
        checkOpacity: false,
        checkVisibilityCSS: true,
      })
    ) {
      return false;
    }
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}
