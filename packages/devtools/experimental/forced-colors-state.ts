/**
 * Nightly experimental check: Forced-Colors active-state and control-boundary audit.
 *
 * When `@media (forced-colors: active)` is active (Windows High Contrast /
 * emulated forced-colors), CSS background colors collapse to `Canvas` and
 * box-shadows are stripped. Controls that rely solely on background fills lose
 * their boundaries or active-state distinction unless they emit a visible
 * border, outline, underline, or weight cue.
 *
 * Checks only run when `(forced-colors: active)` matches; otherwise returns `[]`.
 *
 * @experimental AXM_DEVTOOLS_FORCED_COLORS_STATE
 */
import {
  attachElementRef,
  describeElement,
  isElementVisible,
  type DevtoolsFinding,
} from "../types.ts";

export interface ForcedColorsStateEvidence extends Record<string, unknown> {
  readonly kind:
    | "inverted-surface-border"
    | "switch-boundary"
    | "active-state-indistinguishable";
  readonly borderSignature?: string;
  readonly peerCount?: number;
}

export type ForcedColorsStateFinding =
  DevtoolsFinding<ForcedColorsStateEvidence>;

function isTransparentColor(value: string): boolean {
  const norm = value.trim().toLowerCase();
  return (
    norm === "transparent" ||
    norm === "rgba(0, 0, 0, 0)" ||
    norm === "rgba(0,0,0,0)"
  );
}

function visibleBorderSides(style: CSSStyleDeclaration): string[] {
  const sides: Array<
    ["top" | "right" | "bottom" | "left", string, string, string]
  > = [
    ["top", style.borderTopStyle, style.borderTopWidth, style.borderTopColor],
    [
      "right",
      style.borderRightStyle,
      style.borderRightWidth,
      style.borderRightColor,
    ],
    [
      "bottom",
      style.borderBottomStyle,
      style.borderBottomWidth,
      style.borderBottomColor,
    ],
    [
      "left",
      style.borderLeftStyle,
      style.borderLeftWidth,
      style.borderLeftColor,
    ],
  ];
  const visible: string[] = [];
  for (const [name, bStyle, bWidth, bColor] of sides) {
    const px = parseFloat(bWidth);
    if (
      bStyle !== "none" &&
      bStyle !== "hidden" &&
      Number.isFinite(px) &&
      px > 0 &&
      !isTransparentColor(bColor)
    ) {
      visible.push(`${name}:${Math.round(px)}px:${bStyle}:${bColor}`);
    }
  }
  return visible;
}

function hasVisibleOutline(style: CSSStyleDeclaration): boolean {
  const px = parseFloat(style.outlineWidth);
  return (
    style.outlineStyle !== "none" &&
    style.outlineStyle !== "hidden" &&
    Number.isFinite(px) &&
    px > 0 &&
    !isTransparentColor(style.outlineColor)
  );
}

function hasVisibleBoundary(el: Element): boolean {
  const style = getComputedStyle(el);
  if (visibleBorderSides(style).length > 0 || hasVisibleOutline(style)) {
    return true;
  }
  for (const pseudo of ["::before", "::after"] as const) {
    const ps = getComputedStyle(el, pseudo);
    if (ps.content === "none" || ps.content === "") continue;
    if (visibleBorderSides(ps).length > 0 || hasVisibleOutline(ps)) {
      return true;
    }
  }
  return false;
}

function pseudoCueSignature(
  el: Element,
  pseudo: "::before" | "::after",
): string {
  const ps = getComputedStyle(el, pseudo);
  if (ps.content === "none" || ps.content === "") return "none";
  const borders = visibleBorderSides(ps).join(",");
  const outline = hasVisibleOutline(ps)
    ? `${Math.round(parseFloat(ps.outlineWidth))}px:${ps.outlineStyle}:${ps.outlineColor}`
    : "none";
  return `b=${borders || "none"};o=${outline};bg=${ps.backgroundColor}`;
}

function visualStateSignature(el: Element): string {
  const style = getComputedStyle(el);
  const borders = visibleBorderSides(style).join(",");
  const outline = hasVisibleOutline(style)
    ? `${Math.round(parseFloat(style.outlineWidth))}px:${style.outlineStyle}:${style.outlineColor}`
    : "none";
  return [
    `bg=${style.backgroundColor}`,
    `fg=${style.color}`,
    `b=${borders || "none"}`,
    `o=${outline}`,
    `fw=${style.fontWeight}`,
    `td=${style.textDecorationLine}`,
    `before=${pseudoCueSignature(el, "::before")}`,
    `after=${pseudoCueSignature(el, "::after")}`,
  ].join("|");
}

function isNativeToggleInput(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === "option") return true;
  if (tag === "input") {
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (type !== "checkbox" && type !== "radio") return false;
    const appearance = getComputedStyle(el).appearance;
    return appearance !== "none";
  }
  return false;
}

function isDisabledControl(el: Element): boolean {
  return (
    el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true"
  );
}

/**
 * Audits inverted surfaces, custom switches, and active/selected toggle peers
 * under `@media (forced-colors: active)`.
 *
 * @experimental AXM_DEVTOOLS_FORCED_COLORS_STATE
 */
export function checkForcedColorsState(
  doc: Document = document,
): ForcedColorsStateFinding[] {
  const view = doc.defaultView;
  if (
    !view ||
    typeof view.matchMedia !== "function" ||
    !view.matchMedia("(forced-colors: active)").matches
  ) {
    return [];
  }

  const findings: ForcedColorsStateFinding[] = [];

  // 1. Inverted spotlight surfaces must retain a visible border or outline.
  for (const el of Array.from(
    doc.body.querySelectorAll(
      '[class*="surface-spotlight"], [data-axm-surface="spotlight"]',
    ),
  )) {
    if (!isElementVisible(el)) continue;
    if (!hasVisibleBoundary(el)) {
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "forced-colors-state",
            rule: "forced-colors.inverted-surface-border",
            feature: "AXM_DEVTOOLS_FORCED_COLORS_STATE",
            severity: "warning",
            confidence: "observed",
            selector: describeElement(el),
            message: `Inverted spotlight surface ${describeElement(el)} has no visible border or outline under forced-colors: active and collapses into Canvas.`,
            evidence: {
              kind: "inverted-surface-border",
              borderSignature: visualStateSignature(el),
            },
          },
          el,
        ),
      );
    }
  }

  // 2. Custom `[role="switch"]` controls must retain a visible boundary.
  for (const sw of Array.from(doc.body.querySelectorAll('[role="switch"]'))) {
    if (!isElementVisible(sw) || isNativeToggleInput(sw)) continue;
    let visibleChrome = hasVisibleBoundary(sw);
    if (!visibleChrome) {
      for (const child of Array.from(sw.querySelectorAll("*"))) {
        if (!isElementVisible(child)) continue;
        if (hasVisibleBoundary(child)) {
          visibleChrome = true;
          break;
        }
        if (child.tagName.toLowerCase() === "svg") {
          const cs = getComputedStyle(child);
          if (
            (cs.stroke &&
              cs.stroke !== "none" &&
              !isTransparentColor(cs.stroke)) ||
            (cs.fill && cs.fill !== "none" && !isTransparentColor(cs.fill))
          ) {
            visibleChrome = true;
            break;
          }
        }
      }
    }
    if (!visibleChrome) {
      findings.push(
        attachElementRef(
          {
            schemaVersion: 1,
            check: "forced-colors-state",
            rule: "forced-colors.switch-boundary",
            feature: "AXM_DEVTOOLS_FORCED_COLORS_STATE",
            severity: "warning",
            confidence: "observed",
            selector: describeElement(sw),
            message: `Custom switch ${describeElement(sw)} has no visible border, outline, or SVG boundary under forced-colors: active.`,
            evidence: {
              kind: "switch-boundary",
              borderSignature: visualStateSignature(sw),
            },
          },
          sw,
        ),
      );
    }
  }

  // 3. Active toggle controls (`aria-pressed|aria-checked|aria-selected="true"`)
  //    must remain visually distinguishable from inactive peer siblings.
  const stateAttrs = ["aria-pressed", "aria-checked", "aria-selected"] as const;
  for (const attr of stateAttrs) {
    for (const active of Array.from(
      doc.body.querySelectorAll(`[${attr}="true"]`),
    )) {
      if (!isElementVisible(active) || isNativeToggleInput(active)) continue;
      const parent = active.parentElement;
      if (!parent) continue;
      const inactivePeers = Array.from(parent.children).filter(
        (child) =>
          child !== active &&
          child.getAttribute(attr) === "false" &&
          isElementVisible(child) &&
          !isNativeToggleInput(child) &&
          !isDisabledControl(child),
      );
      if (inactivePeers.length === 0) continue;

      const activeSig = visualStateSignature(active);
      const matchingPeers = inactivePeers.filter(
        (peer) => visualStateSignature(peer) === activeSig,
      );
      if (matchingPeers.length > 0) {
        findings.push(
          attachElementRef(
            {
              schemaVersion: 1,
              check: "forced-colors-state",
              rule: "forced-colors.active-state-indistinguishable",
              feature: "AXM_DEVTOOLS_FORCED_COLORS_STATE",
              severity: "warning",
              confidence: "heuristic",
              selector: describeElement(active),
              message: `Active control ${describeElement(active)} (${attr}="true") is visually indistinguishable from ${matchingPeers.length} inactive peer(s) under forced-colors: active.`,
              evidence: {
                kind: "active-state-indistinguishable",
                borderSignature: activeSig,
                peerCount: matchingPeers.length,
              },
            },
            active,
          ),
        );
      }
    }
  }

  return findings;
}
